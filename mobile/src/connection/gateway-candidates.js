/**
 * gateway-candidates — which addresses to try for what the user typed, and what
 * to say when none of them answers. Pure; tested in
 * src/__tests__/gateway-candidates.test.js.
 *
 * A gateway on a tailnet can be reached two ways:
 *   wss://<machine>.<tailnet>.ts.net          `tailscale serve` (https, port 443)
 *   ws://<machine>.<tailnet>.ts.net:18789     straight to the gateway's port
 *   ws://100.x.y.z:18789                      the same, by Tailscale IP
 * The user should not have to know which one is set up, so a MagicDNS name is
 * tried both ways (serve first) and the first that answers is saved.
 *
 * Plain ws is only ever an automatic fallback INSIDE a tailnet (WireGuard
 * already encrypts it). An https/wss address anywhere else is never downgraded.
 */
import { GATEWAY_DEFAULT_PORT, gatewayHost, isTailscaleHost, normalizeGatewayUrl } from './connection-logic';

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const isIp = (host) => IPV4.test(host) || host.startsWith('[');
const portOf = (url) => /:(\d+)$/.exec(url)?.[1] || null;
const uniq = (list) => [...new Set(list.filter(Boolean))];

/** True for names that only exist on a home / office network. */
function isLocalName(host) {
  return !host.includes('.') || /\.(local|lan|home|internal|home\.arpa)$/.test(host);
}

/**
 * Addresses to try, best first. `alt` adds known addresses of the same gateway
 * (pairing QR, a saved profile's altUrls). [] when the input has no host.
 */
export function gatewayUrlCandidates(raw, alt = []) {
  const url = normalizeGatewayUrl(raw);
  const extra = (alt || []).map((a) => normalizeGatewayUrl(a));
  if (!url) return uniq(extra);
  const host = gatewayHost(url);
  const port = portOf(url);
  const secure = url.startsWith('wss://');
  const typedScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(String(raw).trim());
  const typedPort = typedScheme || port !== String(GATEWAY_DEFAULT_PORT) || new RegExp(`:${GATEWAY_DEFAULT_PORT}(\\D|$)`).test(String(raw));
  const direct = `ws://${host}:${GATEWAY_DEFAULT_PORT}`;
  const serve = `wss://${host}`;
  let own;
  if (isTailscaleHost(url)) {
    if (isIp(host)) {
      // No certificate covers a bare IP, so https on one is almost always a typo for the direct port.
      own = secure ? [url, direct] : [url];
    } else if (secure) own = [url, serve, direct];
    else if (!typedPort) own = [serve, direct];
    else if (port === String(GATEWAY_DEFAULT_PORT)) own = [url, serve];
    else own = typedScheme ? [url, serve, direct] : [`wss://${host}:${port}`, url]; // `serve --https=8443`
  } else if (!secure && !typedPort && !isIp(host) && !isLocalName(host)) {
    own = [serve, url]; // a public name is normally behind https
  } else {
    own = [url];
  }
  return uniq([...own, ...extra]);
}

/** Why one address did not answer: dns | refused | timeout | tls | proxy | not-infinibot | network. */
export function classifyReachFailure(message, { timedOut = false, opened = false } = {}) {
  const m = String(message || '');
  if (opened) return 'not-infinibot'; // a WebSocket opened but never introduced itself
  if (/network error or non-101/i.test(m)) return 'network'; // Node: could be either, so claim neither
  if (/failed to connect to .* after \d+ ?ms/i.test(m)) return 'timeout'; // Android: no answer, not a refusal
  if (/\b50[234]\b|bad gateway|service unavailable/i.test(m)) return 'proxy';
  if (/enotfound|eai_again|resolve host|hostname could not be found|no address associated|name not resolved|nodename nor servname/i.test(m)) return 'dns';
  if (/econnrefused|connection refused|could not connect to the server|failed to connect/i.test(m)) return 'refused';
  if (/cert|ssl|tls|trust anchor/i.test(m)) return 'tls';
  if (/\b(101|200|30\d|40\d|426)\b|unexpected server response|bad response from the server|non-101/i.test(m)) return 'not-infinibot';
  if (timedOut || /timed? ?out|etimedout|ehostunreach|enetunreach|no route/i.test(m)) return 'timeout';
  return 'network';
}

/**
 * One message for a failed attempt over every candidate.
 * @param attempts [{ url, reason, detail }]
 */
export function describeReachFailure(attempts) {
  const list = attempts || [];
  const first = list[0]?.url || '';
  const host = gatewayHost(first) || 'the gateway';
  const has = (r) => list.some((a) => a.reason === r);
  const tailnet = list.some((a) => isTailscaleHost(a.url));
  const tried = list.length > 1 ? `\n\nTried ${list.map((a) => a.url).join(', ')}.` : '';

  if (has('proxy')) {
    return `Tailscale reached ${host}, but InfiniBot is not running there. Start InfiniBot on that computer and try again.${tried}`;
  }
  if (has('not-infinibot')) {
    return `Something answered at ${host}, but it is not an InfiniBot gateway. Check the port (InfiniBot uses ${GATEWAY_DEFAULT_PORT}).${tried}`;
  }
  if (tailnet) {
    const refused = has('refused');
    if (refused) {
      return `${host} is online, but nothing accepts connections on that port. On the computer, open Setup › Remote access in InfiniBot to share it over Tailscale.${tried}`;
    }
    if (has('dns') && list.every((a) => a.reason === 'dns')) {
      return `This phone can't find ${host}. Turn on Tailscale on the phone, signed in to the same account as the computer, then try again. If it is already on, use the computer's 100.x address.`;
    }
    if (has('tls')) {
      return `The secure certificate for ${host} was not accepted. Use the full *.ts.net name, or ws://${host}:${GATEWAY_DEFAULT_PORT}.${tried}`;
    }
    return `${host} did not answer. Check that Tailscale is on for both this phone and the computer (same account), and that the computer is awake.${tried}`;
  }
  if (has('dns')) return `This phone can't find ${host}. Check the spelling, or use the computer's IP address.${tried}`;
  if (has('refused')) return `${host} is online, but nothing accepts connections on that port. Check that InfiniBot is running and the port is ${GATEWAY_DEFAULT_PORT}.${tried}`;
  if (has('tls')) return `The secure certificate for ${host} was not accepted.${tried}`;
  return `${host} did not answer. Use the same Wi-Fi as the computer, or connect both with Tailscale.${tried}`;
}

/**
 * The address to use on reconnect attempt `n` (0-based): stay on the saved one
 * for two tries, then walk the alternates. `url` first when there are none.
 */
export function reconnectUrl(url, altUrls, attempt) {
  const all = uniq([url, ...(altUrls || [])]);
  if (all.length < 2 || attempt < 2) return url;
  return all[(attempt - 1) % all.length];
}
