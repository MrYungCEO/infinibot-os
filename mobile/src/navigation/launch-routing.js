/**
 * launch-routing — where the app lands on open, and the one rule for alerts
 * (pure; unit-tested in src/__tests__/launch-routing.test.js).
 *
 *   Cold start always lands on Chat. Alerts open only when the user taps an
 *   alert (push, in-app banner, a row in the Alerts list) or the Alerts entry.
 *
 * What used to send a cold start to Alerts:
 *   1. getLastNotificationResponseAsync() keeps returning the last push the
 *      user EVER tapped, so every later launch "re-tapped" it.
 *   2. The launch URL of Expo Go / dev builds (exp://host:8081,
 *      exp+infinibot://expo-development-client/?url=…) did not parse, and an
 *      unknown link fell back to the Alerts list.
 *   3. A push or banner without a deep link opened the Alerts list instead of
 *      the alert that was tapped.
 */
import { resolveDeepLink, parseDeepLink } from './deep-links';

export const DEFAULT_TAB = 'Chat';
/** The landing route. Also where "close" goes when there is nothing to go back to. */
export const DEFAULT_ROUTE = Object.freeze({ name: 'MainTabs', params: Object.freeze({ screen: DEFAULT_TAB }) });
export const ALERT_DETAIL_ROUTE = 'NotificationDetailModal';
export const ALERTS_LIST_ROUTE = 'NotificationsModal';
/** AsyncStorage key: the last push response we already acted on. */
export const HANDLED_PUSH_KEY = '@infinibot/handled-push-response';

/**
 * The deep link to open for the URL the OS launched the app with, or null to
 * stay on the default route. Only links that resolve to a real screen count.
 */
export function launchLinkFromUrl(url, { platform = 'ios', plugins = null } = {}) {
  const s = typeof url === 'string' ? url.trim() : '';
  if (!s) return null;
  if (platform === 'web') {
    // On web the "initial URL" is the page address; only /m/<route> is a link.
    if (!/^https?:\/\/[^/]+\/m\/[^?#\s]+/i.test(s)) return null;
  }
  // Dev-client launcher URL (exp+<slug>://expo-development-client/?url=…).
  if (/^exp\+[a-z0-9.-]+:\/\//i.test(s)) return null;
  // Expo Go / dev server root (exp://host:port with no "/--/<path>").
  if (/^exps?:\/\//i.test(s) && !/\/--\/./.test(s)) return null;
  const parsed = parseDeepLink(s);
  if (!parsed || !parsed.path) return null; // bare infinibot:// → default route
  const target = resolveDeepLink(s, { plugins });
  if (target.unknown) return null;
  return s;
}

/** Where an unrecognised deep link lands: Chat, never the Alerts list. */
export function fallbackRouteForUnknownLink() {
  return DEFAULT_ROUTE;
}

/** Stable id for a push response (same tap → same key, across launches). */
export function pushResponseKey(resp) {
  const n = resp?.notification;
  if (!n) return null;
  const id = n.request?.identifier;
  if (!id) return null;
  return `${id}|${resp.actionIdentifier || 'default'}|${n.date ?? ''}`;
}

/**
 * Remembers which push taps were already handled, in memory and in storage,
 * so the cold-start replay and the response listener (which can both see the
 * same tap) act once, and a tap from a previous launch never re-opens.
 *
 * @param storage { getItem(k): Promise<string|null>, setItem(k, v): Promise }
 */
export function createPushTapGate(storage) {
  const seen = new Set();
  return {
    async shouldHandle(resp) {
      const key = pushResponseKey(resp);
      if (!key) return false;
      if (seen.has(key)) return false;
      seen.add(key);
      let last = null;
      try { last = await storage?.getItem?.(HANDLED_PUSH_KEY); } catch {}
      if (last === key) return false;
      try { await storage?.setItem?.(HANDLED_PUSH_KEY, key); } catch {}
      return true;
    },
  };
}

/** Turn a push response into the alert object the detail sheet renders. */
export function alertFromPushResponse(resp) {
  const n = resp?.notification;
  const content = n?.request?.content || {};
  const data = content.data && typeof content.data === 'object' ? content.data : {};
  return alertFromPayload({
    ...data,
    id: data.notificationId || data.id || n?.request?.identifier,
    title: content.title ?? data.title,
    body: content.body ?? data.body,
    createdAt: data.createdAt ?? (typeof n?.date === 'number' ? n.date : undefined),
    data,
    source: data.source || 'push',
  });
}

/** Normalise any alert payload (banner item, history row, push data). */
export function alertFromPayload(p) {
  if (!p || typeof p !== 'object') return null;
  const deepLink = p.deepLink || p.link?.deepLink || p.url || p.webUrl || p.link?.webUrl || null;
  const out = { ...p };
  delete out._bannerId;
  if (deepLink && !out.deepLink) out.deepLink = deepLink;
  if (!out.category && (p.type || p.kind)) out.category = p.type || p.kind;
  return out;
}

/** The navigation call for "the user tapped this alert": its own sheet. */
export function routeForAlertTap(alert) {
  return { name: ALERT_DETAIL_ROUTE, params: { notification: alertFromPayload(alert) || {} } };
}

/** "Close" on an alert sheet: back if there is history, else to Chat. */
export function closeAlertRoute(canGoBack) {
  return canGoBack ? { back: true } : { ...DEFAULT_ROUTE };
}
