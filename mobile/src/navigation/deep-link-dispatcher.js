/**
 * deep-link-dispatcher — one place that OPENS a deep link, whoever received
 * it (OS Linking cold/warm start, push tap, in-app banner, notification
 * detail, proactive overlay). App.js registers the real handler once the
 * navigator is mounted; links that arrive earlier (cold start from a push or
 * a Telegram link) are queued and replayed.
 */
let handler = null;
const queue = [];

export function setDeepLinkHandler(fn) {
  handler = typeof fn === 'function' ? fn : null;
  if (handler) {
    while (queue.length) {
      try { handler(queue.shift()); } catch {}
    }
  }
}

/** Open a link; returns true when handled now, false when queued. */
export function openDeepLink(link) {
  if (!link || typeof link !== 'string') return false;
  if (!handler) {
    queue.push(link);
    return false;
  }
  handler(link);
  return true;
}

// ── Alerts ─────────────────────────────────────────────────────────────
// "The user tapped this alert" (push, in-app banner) opens that alert in its
// own sheet — never the Alerts list, and never on a plain cold start.
let alertHandler = null;
const alertQueue = [];

export function setAlertHandler(fn) {
  alertHandler = typeof fn === 'function' ? fn : null;
  if (alertHandler) {
    while (alertQueue.length) {
      try { alertHandler(alertQueue.shift()); } catch {}
    }
  }
}

/** Open one alert's sheet; returns true when handled now, false when queued. */
export function openAlert(alert) {
  if (!alert || typeof alert !== 'object') return false;
  if (!alertHandler) {
    alertQueue.push(alert);
    return false;
  }
  alertHandler(alert);
  return true;
}

export function __resetDispatcherForTests() {
  handler = null;
  queue.length = 0;
  alertHandler = null;
  alertQueue.length = 0;
}
