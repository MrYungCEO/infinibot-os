/**
 * secure-address — the https address of the gateway this app is signed in to.
 * Pure apart from the injected calls; tested in src/__tests__/secure-address.test.js.
 *
 * iOS refuses plain http outside the user's own network, and the web app only
 * signs in from a secure page. Most gateways have (or can get) a private
 * `tailscale serve` name: https://<machine>.<tailnet>.ts.net.
 *
 * Is it the same gateway? The name is only taken from
 *   - the gateway itself, over the connection already signed in to it: it reports
 *     the Serve link that forwards to its own port, or
 *   - the saved connection's other addresses (from its pairing code).
 * It must be https on *.ts.net, where the certificate proves the machine's name,
 * and an InfiniBot gateway must greet us there. That check sends no credential,
 * so nothing secret ever reaches an address that has not passed it.
 */
import { reachGateway } from './probe';
import { gatewayHost, normalizeGatewayUrl } from './connection-logic';

const RPC_TIMEOUT_MS = 8000;

/** wss://name.tailnet.ts.net[:port], or null for anything else. */
export function secureTailnetUrl(raw) {
  if (typeof raw !== 'string' || !/^(https|wss):\/\//i.test(raw.trim())) return null;
  const url = normalizeGatewayUrl(raw);
  if (!url || !url.startsWith('wss://')) return null;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+\.ts\.net$/.test(gatewayHost(url)) ? url : null;
}

function within(promise, ms) {
  let t;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, no) => { t = setTimeout(() => no(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(t));
}

/**
 * What this gateway can offer:
 *   { state: 'ready', url }          answers; safe to use
 *   { state: 'unreachable', url }    it exists, this phone can't get to it
 *   { state: 'create' }              one call away (setUpSecureAddress)
 *   { state: 'blocked', message }    needs a step on the computer first
 *   { state: 'unknown' }             the gateway did not say
 * `direct`: ws://<machine>.ts.net:<port>, when the gateway reported its name.
 */
export async function findSecureAddress({
  altUrls = [], sendReq, pairingInfo, reach = reachGateway, timeoutMs = RPC_TIMEOUT_MS,
} = {}) {
  const answers = async (url) => Boolean((await reach(url).catch(() => null))?.ok);
  const saved = [...new Set(altUrls.map(secureTailnetUrl).filter(Boolean))];
  for (const url of saved) if (await answers(url)) return { state: 'ready', url };

  let status = null;
  if (sendReq) status = await within(sendReq('network.tailscale.remote.status', {}), timeoutMs).catch(() => null);
  const name = typeof status?.dnsName === 'string' ? status.dnsName.toLowerCase() : '';
  const direct = /\.ts\.net$/.test(name) && status.gatewayPort ? `ws://${name}:${status.gatewayPort}` : null;
  const extra = direct ? { direct } : {};

  const map = status?.gatewayMapping;
  let url = map && (!map.path || map.path === '/') ? secureTailnetUrl(map.url) : null;
  // Accounts that may not read the network status: the pairing page has the name too.
  if (!url && !status && pairingInfo) url = secureTailnetUrl((await pairingInfo().catch(() => null))?.tailnetUrl);
  if (url && !saved.includes(url) && (await answers(url))) return { state: 'ready', url, ...extra };
  if (url || saved.length) return { state: 'unreachable', url: url || saved[0], ...extra };
  if (status?.nextStep === 'create') return { state: 'create', ...extra };
  if (status?.nextStep) return { state: 'blocked', nextStep: status.nextStep, message: String(status.message || ''), ...extra };
  return { state: 'unknown', ...extra };
}

/** Ask the gateway to share itself on its private https name. Only on the user's tap. */
export async function setUpSecureAddress({ sendReq, reach = reachGateway, tries = 3, pauseMs = 1500 } = {}) {
  let made;
  try {
    made = await sendReq('network.tailscale.remote.create', {});
  } catch (e) {
    return { ok: false, error: e?.message || 'The computer could not set it up.' };
  }
  const url = secureTailnetUrl(made?.url);
  if (!url) return { ok: false, error: 'The computer did not return a secure address.' };
  // The first visit makes Tailscale issue the certificate, which takes a moment.
  for (let i = 0; i < tries; i += 1) {
    if ((await reach(url).catch(() => null))?.ok) return { ok: true, url };
    if (i < tries - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return { ok: false, url, error: 'The secure address is set up, but this phone can’t reach it yet. Turn on Tailscale on this phone, then try again.' };
}

/** A private address iOS lets the app use without https (see app.json › NSAppTransportSecurity). */
export function isPrivateHost(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || (!h.includes('.') && !h.startsWith('[')) || /\.(local|ts\.net)$/.test(h)) return true;
  if (/^\[(::1|f[cd][0-9a-f]{2}:|fe80:)/.test(h)) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
