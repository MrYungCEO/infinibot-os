/**
 * screen-registry — the single source of truth for "every page this app has".
 *
 * Historically this catalogue lived inline in `MoreScreen` (App.js) and the
 * More index was the only thing that could read it. The Launchpad (a
 * search-centric page switcher) needs the exact same list, and the one thing
 * guaranteed to rot is a second hand-maintained copy. So the catalogue and the
 * routing rules moved here, and BOTH surfaces derive from them:
 *
 *   App.js  MoreScreen      -> SCREEN_SECTIONS + navigateToScreen()
 *   components/Launchpad.js -> SCREEN_SECTIONS + navigateToScreen()
 *
 * The catalogue is deliberately short: 13 core pages (CORE_PAGES) plus one
 * "Full InfiniBot" entry that opens the real web app in the in-app browser.
 * navigateToScreen() enforces it: an entry whose native screen is not a core
 * page (an old deep link, a graph node, a chat link) opens its web page in the
 * browser instead (navigation/web-routes.js).
 *
 * Entry shape — exactly one routing key per item:
 *   { key, title, icon, desc, highlight?,
 *     tab?           -> a bottom-tab destination ('Chat', 'Business', ...);
 *                       `params: { screen }` opens a screen inside that tab
 *     screen?        -> a root-stack modal, via SCREEN_ROUTES
 *     businessScreen?-> a route nested in the Business stack
 *     webPath?       -> a web parity surface, via the WebSurface host
 *   }
 *
 * `navigateToScreen` takes the ROOT navigator (NavigationContainer ref, or
 * `navigation.getParent()` from inside a tab) so one implementation serves the
 * More screen, the Launchpad, and anything added later.
 */
import { coreOrWeb } from './web-routes';
import { isFinanceEntry, storePolicy } from '../lib/store-policy';

/**
 * `screen:` value -> root-stack modal route name.
 *
 * This was a `switch` inside MoreScreen. As data it is enumerable, so the
 * Launchpad can tell a routable entry from a broken one instead of silently
 * doing nothing on tap.
 */
export const SCREEN_ROUTES = {
  GridScreen:                'GridModal',
  TerminalsScreen:           'TerminalsModal',
  FederationDirectoryScreen: 'FederationDirectoryModal',
  NeuralMeshScreen:          'NeuralMeshModal',
  MeshGamificationScreen:    'MeshGamificationModal',
  AgentsScreen:              'AgentsModal',
  CronScreen:                'CronModal',
  MemoryScreen:              'MemoryModal',
  GlassesScreen:             'GlassesModal',
  VideoScreen:               'VideoModal',
  ActivityScreen:            'ActivityModal',
  AutonomyScreen:            'AutonomyModal',
  HardwareScreen:            'HardwareModal',
  CampaignsScreen:           'CampaignsModal',
  DisciplineScreen:          'DisciplineModal',
  NotificationsCenterScreen: 'NotificationsModal',
  SettingsScreen:            'SettingsModal',
  CreditsScreen:             'CreditsModal',
  ReportsScreen:             'ReportsModal',
  OversightScreen:           'OversightModal',
  ContentPagesScreen:        'ContentModal',
  ContentIntelScreen:        'ContentIntelModal',
  CMOChatScreen:             'CMOChatModal',
  TrendsScreen:              'TrendsModal',
  GrowthScreen:              'GrowthModal',
  WorkflowsScreen:           'WorkflowsModal',
  PluginsScreen:             'PluginsModal',
  ApprovalsScreen:           'ApprovalsModal',
  ConnectionsScreen:         'ConnectionsModal',
  InfiniCallScreen:          'InfiniCallModal',
  LearnScreen:               'LearnModal',
  InboxScreen:               'InboxModal',
  CommsScreen:               'CommsModal',
  DocumentsScreen:           'DocumentsModal',
  VaultScreen:               'VaultModal',
  FilesScreen:               'FilesModal',
  SecureFilesScreen:         'SecureFilesModal',
  GoalsPhasesScreen:         'GoalsModal',
  WorkspaceScreen:           'WorkspaceModal',
  AgencyDailyScreen:         'AgencyDailyModal',
  AgencyOperationsScreen:    'AgencyOperationsModal',
  AgencyTopologyScreen:      'AgencyTopologyModal',
  ProductCatalogScreen:      'ProductCatalogModal',
  WhiteboardScreen:          'WhiteboardModal',
  ScheduleScreen:            'ScheduleModal',
  KnowledgeGraphScreen:      'KnowledgeGraphModal',
};

/**
 * `screen:` values that are NOT a root modal but a route inside the Business
 * stack (the KIS command centers). Kept separate from SCREEN_ROUTES because
 * they need the MainTabs -> Business -> route nesting.
 */
export const BUSINESS_STACK_SCREENS = {
  ExecutiveCommandCenterScreen:  'ExecutiveCommandCenter',
  OperationsCommandCenterScreen: 'OperationsCommandCenter',
  OpsAgentsScreen:               'OpsAgents',
};

/**
 * The one voice surface: the InfiniBot call page (screens/InfiniCallScreen) —
 * the friendly face, local voice through the gateway (Whisper → the selected
 * gateway agent or CLI session → Kokoro), quick voice capture. Every voice
 * entry point opens it: the More/Launchpad "InfiniBot" item, the dock's center
 * button, the terminal/chat/glasses voice buttons, infinibot://voice|call.
 */
export const VOICE_ENTRY = {
  key: 'voice',
  title: 'Voice',
  icon: 'mic-outline',
  screen: 'InfiniCallScreen',
  desc: 'Talk to InfiniBot — voice calls and quick capture',
};

/** Open the InfiniBot call page from any navigator (nested navigators bubble up). */
export function openVoice(nav) {
  return navigateToScreen(nav, VOICE_ENTRY);
}

/**
 * The core pages — the ONLY pages in the tab bar, the More page and the
 * Launchpad. Each one is a native, phone-first screen. Everything else in
 * InfiniBot is reached through FULL_WEB_ENTRY, the in-app browser on the real
 * web app (navigation/web-routes.js lists those pages).
 */
export const CORE_PAGES = [
  { key: 'chat',        title: 'Chat',        icon: 'chatbubble-ellipses-outline', tab: 'Chat',  desc: 'Talk to your agents' },
  { key: 'agents',      title: 'Agents',      icon: 'people-circle-outline', tab: 'Agents', desc: 'Your agents, mesh map, 3D office, activity, workflows, reviews and issues' },
  VOICE_ENTRY,
  { key: 'tasks',       title: 'Tasks',       icon: 'checkbox-outline',      tab: 'Board', desc: 'Projects and the kanban board' },
  { key: 'memory',      title: 'Memory',      icon: 'albums-outline',        screen: 'MemoryScreen', desc: 'Agent memory files and the knowledge graph' },
  { key: 'business',    title: 'Business',    icon: 'briefcase-outline',     tab: 'Business', desc: 'Revenue, clients, projects and workforce' },
  { key: 'builder',     title: 'App Builder', icon: 'code-slash-outline',    screen: 'WorkspaceScreen', desc: 'Build apps with an agent: chat, preview, files, diffs' },
  { key: 'files',       title: 'Files',       icon: 'folder-open-outline',   screen: 'FilesScreen', desc: 'Browse, preview, upload and share files' },
  { key: 'inbox',       title: 'Inbox',       icon: 'mail-outline',          screen: 'InboxScreen', desc: 'Unified email inbox with suggested replies' },
  { key: 'schedule',    title: 'Schedule',    icon: 'calendar-outline',      screen: 'ScheduleScreen', desc: 'Calendar and every recurring job' },
  { key: 'terminals',   title: 'Terminals',   icon: 'terminal-outline',      screen: 'TerminalsScreen', desc: 'Live shells: Claude, Codex, OpenCode, bash' },
  { key: 'content',     title: 'Content',     icon: 'film-outline',          screen: 'ContentPagesScreen', desc: 'Pages, scripts, generation and publishing' },
  // The iOS store build leaves out the trading pages (lib/store-policy.js).
].filter((p) => !(storePolicy().hideTrading && isFinanceEntry(p)));

/** The one way into every other page: the real web app in the in-app browser. */
export const FULL_WEB_ENTRY = {
  key: 'fullweb',
  title: 'Full InfiniBot',
  icon: 'globe-outline',
  webPath: '/dashboard',
  desc: 'Every other page — dashboard, documents, research, settings, plugins — in the built-in browser',
  highlight: true,
};

export const SCREEN_SECTIONS = [
  { title: 'Pages', items: CORE_PAGES },
  { title: 'Everything else', items: [FULL_WEB_ENTRY] },
];

/** The More page shows the same catalogue as the Launchpad. */
export const MORE_SECTIONS = SCREEN_SECTIONS;

/**
 * Controls of the APP itself (which gateway, push alerts, language). They are
 * not InfiniBot pages and have no web equivalent, so they stay native and sit
 * in a small strip under the pages. `appUtility` keeps navigateToScreen() from
 * sending them to the browser.
 */
export const APP_UTILITIES = [
  { key: 'connections', title: 'Connections', icon: 'swap-horizontal-outline', screen: 'ConnectionsScreen', appUtility: true, desc: 'InfiniBot Cloud or your own gateway' },
  { key: 'notifications', title: 'Alerts', icon: 'notifications-outline', screen: 'NotificationsCenterScreen', appUtility: true, desc: 'Recent alerts on this phone' },
  { key: 'approvals', title: 'Approvals', icon: 'hand-left-outline', screen: 'ApprovalsScreen', appUtility: true, desc: 'Approve or deny agent requests' },
  { key: 'appsettings', title: 'App settings', icon: 'settings-outline', screen: 'SettingsScreen', appUtility: true, desc: 'Notifications, language and this app' },
];

/** Every entry, flattened, each tagged with the section it came from. */
export function flattenScreens(sections = SCREEN_SECTIONS) {
  const out = [];
  for (const section of sections) {
    for (const item of section.items) out.push({ ...item, section: section.title });
  }
  return out;
}

/**
 * True when every character of `q` appears in `s` in order. Typo-tolerant
 * ("dsh" -> "Dashboard") without the cost of a real fuzzy scorer.
 */
export function isSubsequence(s, q) {
  let i = 0;
  for (const ch of s) {
    if (ch === q[i]) {
      i += 1;
      if (i === q.length) return true;
    }
  }
  return i === q.length;
}

/** Lowercased match target: title + description + section + route + key. */
export function haystack(entry) {
  return [
    entry.title,
    entry.desc,
    entry.section,
    entry.tab,
    entry.screen,
    entry.businessScreen,
    entry.webPath,
    entry.pluginId,
    entry.key,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Substring anywhere in the haystack, OR a subsequence match against the short
 * title alone. Subsequence is deliberately NOT run over the description - the
 * prose is long enough that almost any query would match it.
 */
export function matchesQuery(entry, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  if (haystack(entry).includes(q)) return true;
  return isSubsequence(String(entry.title || '').toLowerCase(), q);
}

/**
 * Filter the catalogue for the Launchpad. Returns the surviving sections (empty
 * ones dropped) plus the flat, in-render-order list so the caller can address
 * results by index.
 */
export function filterScreens(rawQuery, sections = SCREEN_SECTIONS) {
  const q = String(rawQuery || '').trim();
  const outSections = [];
  const flat = [];
  for (const section of sections) {
    const items = section.items
      .map((item) => ({ ...item, section: section.title }))
      .filter((item) => matchesQuery(item, q));
    if (!items.length) continue;
    // Keep the section's own fields (plugin id, monogram, accent …).
    outSections.push({ ...section, items });
    flat.push(...items);
  }
  return { sections: outSections, flat };
}

/** True when an entry has a routing key this app knows how to follow. */
export function isRoutable(entry) {
  if (!entry) return false;
  if (entry.tab || entry.webPath || entry.businessScreen || entry.webFallback) return true;
  return Boolean(SCREEN_ROUTES[entry.screen] || BUSINESS_STACK_SCREENS[entry.screen]);
}

// React Navigation 7: `navigate()` to a route that exists further down the
// stack PUSHES A SECOND COPY unless told to pop back to it. From an open modal
// that stacked a whole new tab tree (every tab screen mounted and polling
// again) on top. Tab destinations always return to the one MainTabs.
const TO_EXISTING = { pop: true };

/**
 * Navigate to a catalogue entry.
 *
 * @param rootNav  the ROOT navigator - NavigationContainer ref (Launchpad) or
 *                 `navigation.getParent()` from a tab screen (MoreScreen).
 * @param entry    a SCREEN_SECTIONS item.
 * @param ctx      { gateway, notifications, switchSession? }
 * @returns true when a navigation was performed.
 */
export function navigateToScreen(rootNav, rawEntry, ctx = {}) {
  if (!rawEntry) return false;
  // Pages that are not core open in the in-app browser.
  const entry = coreOrWeb(rawEntry);
  // Links and alerts can still name a page this store build leaves out.
  if (storePolicy().hideTrading && isFinanceEntry(entry)) return false;
  const { gateway, notifications } = ctx;

  const extra = entry.params && typeof entry.params === 'object' ? entry.params : {};

  // Bottom-tab destination (optionally a screen nested in that tab's stack).
  if (entry.tab) {
    if (entry.sessionKey && ctx.switchSession) ctx.switchSession(entry.sessionKey);
    // `initial: false` keeps the tab's home screen underneath a nested
    // screen, so Back always has somewhere to go.
    const params = entry.params?.screen ? { initial: false, ...entry.params } : entry.params;
    // `_ts` lets the Agents hub see the same link twice (its tabs are state).
    const sent = entry.tab === 'Agents' && params ? { ...params, _ts: params._ts || Date.now() } : params;
    rootNav?.navigate('MainTabs', { screen: entry.tab, params: sent }, TO_EXISTING);
    return true;
  }

  // Everything that is not a core page: the full web app in the in-app browser.
  if (entry.webPath) {
    // `_ts` re-navigates a browser that is already open on the same path.
    rootNav?.navigate('WebSurfaceModal', { path: entry.webPath, title: entry.title, _ts: Date.now() }, TO_EXISTING);
    return true;
  }

  // Business-stack routes. Addressed explicitly through MainTabs so the
  // Business tab stays the parent and back goes to Business home, not More.
  const businessRoute = entry.businessScreen || BUSINESS_STACK_SCREENS[entry.screen];
  if (businessRoute) {
    rootNav?.navigate('MainTabs', {
      screen: 'Business',
      params: { screen: businessRoute, initial: false, params: entry.params },
    }, TO_EXISTING);
    return true;
  }

  const route = SCREEN_ROUTES[entry.screen];
  if (!route) {
    // A native screen this build does not have: fall back to its web page.
    if (entry.webFallback) {
      rootNav?.navigate('WebSurfaceModal', { path: entry.webFallback, title: entry.title });
      return true;
    }
    return false;
  }
  // NotificationsModal / SettingsModal also want the notifications controller.
  const params =
    route === 'NotificationsModal' || route === 'SettingsModal'
      ? { gateway, notifications, ...extra }
      : { gateway, ...extra };
  rootNav?.navigate(route, params);
  return true;
}
