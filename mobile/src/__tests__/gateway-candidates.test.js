/** Cloud / Tailscale / LAN addresses: what is tried, in what order, and what a failure says. */
import { classifyReachFailure, describeReachFailure, gatewayUrlCandidates, reconnectUrl } from '../connection/gateway-candidates';
import { buildPairingPayload, isTailscaleHost, makeSelfHostedProfile, normalizeGatewayUrl, parsePairingPayload } from '../connection/connection-logic';
import { findGateway, reachGateway } from '../connection/probe';
import { buildMobilePairingPayload, pairingAltUrls, pickPairingGatewayUrl } from '../../../ui/src/ui/mobile-pairing';

const TS = 'box.tail1234.ts.net';

describe('normalizeGatewayUrl, Tailscale forms', () => {
  test.each([
    [`${TS}.`, `ws://${TS}:18789`],
    [`BOX.Tail1234.ts.net`, `ws://${TS}:18789`],
    [`${TS}:443`, `wss://${TS}`],
    [`https://${TS}/dashboard`, `wss://${TS}`],
    [`wss://${TS}:443`, `wss://${TS}`],
    ['100.64.0.7', 'ws://100.64.0.7:18789'],
    ['fd7a:115c:a1e0::1', 'ws://[fd7a:115c:a1e0::1]:18789'],
    ['host:99999', ''],
  ])('%s → %s', (a, b) => expect(normalizeGatewayUrl(a)).toBe(b));

  test('only the Tailscale range counts as a tailnet address', () => {
    expect(isTailscaleHost('100.127.1.1')).toBe(true);
    expect(isTailscaleHost('100.128.1.1')).toBe(false);
    expect(isTailscaleHost('[fd7a:115c:a1e0::1]')).toBe(true);
    expect(isTailscaleHost('ts.net.example.com')).toBe(false);
  });
});

describe('gatewayUrlCandidates', () => {
  test.each([
    ['a MagicDNS name: Serve first, then the port', TS, [`wss://${TS}`, `ws://${TS}:18789`]],
    ['a MagicDNS name with the port: that first', `${TS}:18789`, [`ws://${TS}:18789`, `wss://${TS}`]],
    ['https to a MagicDNS name: Serve, then the port', `https://${TS}`, [`wss://${TS}`, `ws://${TS}:18789`]],
    ['Serve on another port', `${TS}:8443`, [`wss://${TS}:8443`, `ws://${TS}:8443`]],
    ['a Tailscale IP: the port', '100.64.0.7', ['ws://100.64.0.7:18789']],
    ['https to a Tailscale IP: no certificate covers it', 'https://100.64.0.7', ['wss://100.64.0.7', 'ws://100.64.0.7:18789']],
    ['a LAN address', '192.168.1.20', ['ws://192.168.1.20:18789']],
    ['a local name', 'mypc.local', ['ws://mypc.local:18789']],
    ['a public name', 'gw.example.com', ['wss://gw.example.com', 'ws://gw.example.com:18789']],
    ['nothing', '', []],
  ])('%s', (_n, raw, want) => expect(gatewayUrlCandidates(raw)).toEqual(want));

  test('a secure public address is never tried without encryption', () => {
    for (const raw of ['https://gw.example.com', 'wss://gw.example.com', 'wss://gw.example.com:8443']) {
      expect(gatewayUrlCandidates(raw).every((u) => u.startsWith('wss://'))).toBe(true);
    }
  });

  test('known alternates come last, once', () => {
    expect(gatewayUrlCandidates(TS, ['100.64.0.7', `wss://${TS}`])).toEqual([`wss://${TS}`, `ws://${TS}:18789`, 'ws://100.64.0.7:18789']);
  });

  test('no address is built in', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../connection/gateway-candidates.js'), 'utf8')
      + require('fs').readFileSync(require('path').join(__dirname, '../connection/connection-logic.js'), 'utf8');
    expect(src).not.toMatch(/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+(?!\.)\b(?!.*\*)/);
  });
});

describe('failure messages', () => {
  test.each([
    ['getaddrinfo ENOTFOUND box', {}, 'dns'],
    ['Unable to resolve host "box"', {}, 'dns'],
    ['connect ECONNREFUSED 1.2.3.4:1', {}, 'refused'],
    ['Received bad response code from server: 502.', {}, 'proxy'],
    ['SSLHandshakeException: Trust anchor', {}, 'tls'],
    ['Expected HTTP 101 response but was 404', {}, 'not-infinibot'],
    ['Received network error or non-101 status code.', {}, 'network'],
    ['failed to connect to /192.168.1.200 (port 18789) from /10.0.0.2 after 10000ms', {}, 'timeout'],
    ['Failed to connect to /192.168.1.200:18789', {}, 'refused'],
    ['', { timedOut: true }, 'timeout'],
    ['', { opened: true }, 'not-infinibot'],
    ['', {}, 'network'],
  ])('%s %j → %s', (m, o, want) => expect(classifyReachFailure(m, o)).toBe(want));

  const at = (url, reason) => ({ url, reason });
  test('off the tailnet: says to turn on Tailscale on the phone', () => {
    expect(describeReachFailure([at(`wss://${TS}`, 'dns'), at(`ws://${TS}:18789`, 'dns')])).toMatch(/Turn on Tailscale on the phone/);
  });
  test('gateway not shared over Tailscale / not running / asleep', () => {
    expect(describeReachFailure([at(`wss://${TS}`, 'refused'), at(`ws://${TS}:18789`, 'refused')])).toMatch(/Remote access/);
    expect(describeReachFailure([at(`wss://${TS}`, 'proxy')])).toMatch(/InfiniBot is not running/);
    expect(describeReachFailure([at('ws://100.64.0.7:18789', 'timeout')])).toMatch(/computer is awake/);
  });
  test('LAN and wrong service', () => {
    expect(describeReachFailure([at('ws://192.168.1.2:18789', 'timeout')])).toMatch(/same Wi-Fi/);
    expect(describeReachFailure([at('ws://192.168.1.2:80', 'not-infinibot')])).toMatch(/not an InfiniBot gateway/);
  });
});

test('reconnectUrl: two tries on the saved address, then the alternates', () => {
  const a = `wss://${TS}`;
  const b = `ws://${TS}:18789`;
  expect([0, 1, 2, 3, 4].map((n) => reconnectUrl(a, [b], n))).toEqual([a, a, b, a, b]);
  expect(reconnectUrl(a, [], 9)).toBe(a);
});

/** A WebSocket whose behaviour depends on the address. */
function fakeSockets(plan) {
  return class {
    constructor(url) {
      const p = plan[url] || { error: 'ENOTFOUND' };
      this.readyState = 0;
      setTimeout(() => {
        if (p.error) return this.onerror?.({ message: p.error });
        this.onopen?.();
        if (p.silent) return this.onclose?.({});
        return this.onmessage?.({ data: JSON.stringify({ type: 'event', event: 'connect.challenge' }) });
      }, p.after || 0);
    }
    close() {}
    send() { throw new Error('a reachability check must not send anything'); }
  };
}

describe('findGateway', () => {
  const serve = `wss://${TS}`;
  const direct = `ws://${TS}:18789`;
  test('prefers Serve even when the direct port answers first', async () => {
    const WebSocketImpl = fakeSockets({ [serve]: { after: 40 }, [direct]: {} });
    expect(await findGateway([serve, direct], { WebSocketImpl })).toMatchObject({ ok: true, url: serve, alive: [serve, direct] });
  });
  test('uses the direct port when Serve is off', async () => {
    const WebSocketImpl = fakeSockets({ [serve]: { error: 'ECONNREFUSED' }, [direct]: {} });
    expect(await findGateway([serve, direct], { WebSocketImpl })).toMatchObject({ ok: true, url: direct });
  });
  test('does not wait for a hanging address longer than the grace time', async () => {
    const WebSocketImpl = fakeSockets({ [serve]: { after: 5000 }, [direct]: {} });
    const t = Date.now();
    expect(await findGateway([serve, direct], { WebSocketImpl, graceMs: 60 })).toMatchObject({ ok: true, url: direct });
    expect(Date.now() - t).toBeLessThan(1500);
  });
  test('reports one message when nothing answers', async () => {
    const r = await findGateway([serve, direct], { WebSocketImpl: fakeSockets({}) });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Tailscale/);
    expect(r.attempts).toHaveLength(2);
  });
  test('another service on the port is not mistaken for a gateway', async () => {
    expect(await reachGateway(direct, { WebSocketImpl: fakeSockets({ [direct]: { silent: true } }) })).toMatchObject({ ok: false, reason: 'not-infinibot' });
  });
});

describe('pairing QR with Tailscale addresses', () => {
  const inputs = { serveUrl: `https://${TS}`, tailnetHostname: TS, tailscaleAddress: '100.64.0.7', port: 18789 };
  test('desktop QR → phone keeps every address', () => {
    const raw = buildMobilePairingPayload({ gatewayUrl: pickPairingGatewayUrl(inputs), password: 'pw', alt: pairingAltUrls(inputs) });
    const p = parsePairingPayload(raw);
    expect(p).toEqual({ gatewayUrl: `wss://${TS}`, secret: 'pw', authMode: 'password', altUrls: [`ws://${TS}:18789`, 'ws://100.64.0.7:18789'] });
    expect(makeSelfHostedProfile(p).altUrls).toEqual(p.altUrls);
    expect(parsePairingPayload(buildPairingPayload(p))).toEqual(p);
  });
  test('an address set by hand is used alone', () => {
    expect(pairingAltUrls({ ...inputs, override: 'wss://gw.example.com' })).toEqual([]);
  });
});
