/**
 * web-problem — what to tell someone when a page of the web app can't open, and
 * the one button that fixes it. Pure; tested in src/__tests__/web-problem.test.js.
 *
 *   webProblem({ code, description, status, cfg }) → { icon, title, body, action }
 *   action: { kind: 'setup' | 'connections' | 'retry', label }
 *
 * `cfg` is what resolveWebBase returned. The system's own wording ("App Transport
 * Security policy…") is never shown.
 */
import { isPrivateHost } from '../connection/secure-address';
import { gatewayHost } from '../connection/connection-logic';

const RETRY = { kind: 'retry', label: 'Try again' };
const CONNECTIONS = { kind: 'connections', label: 'Open Connections' };

/** 'insecure' | 'offline' | 'timeout' | 'notfound' | 'refused' | 'certificate' | 'auth' | 'server' | 'unknown' */
export function classifyWebFailure({ code, description, status } = {}) {
  if (status === 401 || status === 403) return 'auth';
  if (status >= 500) return 'server';
  const d = String(description || '');
  if (code === -1022 || /transport security|secure connection\.?$|CLEARTEXT/i.test(d)) return 'insecure';
  if (code === -1009 || /INTERNET_DISCONNECTED|offline/i.test(d)) return 'offline';
  if (/ERR_(CERT|SSL)|certificate|SSL|TLS/i.test(d) || (code <= -1200 && code >= -1206)) return 'certificate';
  if (code === -1001 || /TIMED?_?.?OUT/i.test(d)) return 'timeout';
  if (code === -1003 || /NAME_NOT_RESOLVED|hostname could not be found/i.test(d)) return 'notfound';
  if (code === -1004 || code === -1005 || /CONNECTION_(REFUSED|RESET|CLOSED)|could not connect|connection was lost/i.test(d)) return 'refused';
  return 'unknown';
}

/** The step that gets this connection a secure address, or null when nothing more is known. */
export function secureStep(fix) {
  switch (fix?.state) {
    case 'create':
      return { body: 'Your computer can make a private, secure address for your own devices. It takes a few seconds.', action: { kind: 'setup', label: 'Set up secure address' } };
    case 'unreachable':
      return { body: 'Your computer has a secure address, but this phone can’t reach it. Turn on Tailscale on this phone, then try again.', action: RETRY };
    case 'blocked':
      return { body: `One step is needed on your computer first. ${fix.message || 'Open Setup › Remote access in InfiniBot.'}`, action: { kind: 'retry', label: 'Check again' } };
    default:
      return null;
  }
}

export function webProblem({ code, description, status, cfg } = {}) {
  const kind = classifyWebFailure({ code, description, status });
  const host = gatewayHost(cfg?.wsUrl) || 'your computer';
  const step = cfg?.limited || kind === 'insecure' ? secureStep(cfg?.fix) : null;
  if (step && !['auth', 'offline', 'server'].includes(kind)) {
    return { icon: 'lock-closed-outline', title: 'Needs a secure address', ...step };
  }
  switch (kind) {
    case 'insecure':
      return {
        icon: 'lock-closed-outline',
        title: 'Needs a secure address',
        body: isPrivateHost(host)
          ? 'On your computer, open Setup › Remote access in InfiniBot and turn it on. Then check again.'
          : `${host} is on the open internet, so it needs an address that starts with https. Change it in Connections.`,
        action: isPrivateHost(host) ? { kind: 'retry', label: 'Check again' } : CONNECTIONS,
      };
    case 'offline':
      return { icon: 'cloud-offline-outline', title: 'You’re offline', body: 'Connect this phone to Wi-Fi or mobile data, then try again.', action: RETRY };
    case 'auth':
      return { icon: 'key-outline', title: 'Your sign-in wasn’t accepted', body: 'The saved password or token no longer works. Update it in Connections.', action: CONNECTIONS };
    case 'server':
      return { icon: 'server-outline', title: 'InfiniBot had a problem', body: 'Your computer answered with an error. Wait a moment, then try again.', action: RETRY };
    case 'certificate':
      return { icon: 'lock-closed-outline', title: 'The secure address isn’t ready', body: `The certificate for ${host} wasn’t accepted. If you just set it up, wait a minute and try again.`, action: RETRY };
    default:
      return {
        icon: 'cloud-offline-outline',
        title: 'Can’t reach your computer',
        body: cfg?.cloud
          ? 'InfiniBot Cloud didn’t answer. Check your internet connection, then try again.'
          : `${host} didn’t answer. Check that it’s awake, InfiniBot is running, and Tailscale is on if you’re away from home.`,
        action: RETRY,
      };
  }
}
