/** Where the in-app browser loads from, and where the gateway credential may go. */
import { navigationPolicy, originOnly, parsePageMessage, pathFromUrl, resolveWebBase, webPageUrl } from '../lib/web-base';
import { buildBeforeContentJS } from '../lib/web-auth-seed';

const TS = 'box.tail1234.ts.net';
const json = (body) => ({ ok: true, json: async () => body });
const net = (map) => async (url) => {
  if (!(url in map)) throw new Error('offline');
  return map[url];
};

describe('resolveWebBase', () => {
  test('Cloud opens the Cloud web app', async () => {
    const c = await resolveWebBase({ cloud: true, wsUrl: 'wss://tenant.example/ws' });
    expect(c).toMatchObject({ base: 'https://cloud.infinibotos.com', prefix: '/app', cloud: true });
    expect(webPageUrl(c, '/mesh')).toBe('https://cloud.infinibotos.com/app/mesh');
    expect(pathFromUrl(c, 'https://cloud.infinibotos.com/app/mesh?x=1')).toBe('/mesh?x=1');
  });
  test('a secure gateway address is used as is', async () => {
    expect(await resolveWebBase({ wsUrl: `wss://${TS}`, fetchImpl: net({}) })).toMatchObject({ base: `https://${TS}`, wsUrl: `wss://${TS}`, limited: false });
  });
  const reach = (...ok) => async (url) => ({ url, ok: ok.includes(url) });
  test('a 100.x address moves to the https name when Serve answers', async () => {
    const ip = 'http://100.64.0.7:18789';
    const fetchImpl = net({ [`${ip}/api/pairing/info`]: json({ tailnetUrl: `https://${TS}` }) });
    expect(await resolveWebBase({ wsUrl: 'ws://100.64.0.7:18789', fetchImpl, reach: reach(`wss://${TS}`) })).toMatchObject({ base: `https://${TS}`, wsUrl: `wss://${TS}`, limited: false });
  });
  test('no https name: the plain machine name still signs in', async () => {
    const sendReq = async () => ({ dnsName: TS, gatewayPort: 18789, gatewayMapping: null, nextStep: 'create' });
    expect(await resolveWebBase({ wsUrl: 'ws://100.64.0.7:18789', fetchImpl: net({}), sendReq, reach: reach(`ws://${TS}:18789`) }))
      .toMatchObject({ base: `http://${TS}:18789`, limited: false, fix: { state: 'create' } });
  });
  test('without Serve it keeps the typed address and says it is limited', async () => {
    expect(await resolveWebBase({ wsUrl: 'ws://192.168.1.2:18789', fetchImpl: net({}), reach: reach() })).toMatchObject({ base: 'http://192.168.1.2:18789', limited: true });
  });
  test('a gateway cannot send the credential to a non-Tailscale host', async () => {
    const fetchImpl = net({ 'http://192.168.1.2:18789/api/pairing/info': json({ tailnetUrl: 'https://evil.example' }) });
    expect((await resolveWebBase({ wsUrl: 'ws://192.168.1.2:18789', fetchImpl, reach: reach('wss://evil.example') })).base).toBe('http://192.168.1.2:18789');
  });
});

describe('navigation', () => {
  const local = { base: `https://${TS}`, prefix: '', cloud: false };
  const cloud = { base: 'https://cloud.infinibotos.com', prefix: '/app', cloud: true };
  test.each([
    [local, `https://${TS}/mesh`, 'stay'],
    [local, 'https://example.com', 'external'],
    [local, 'mailto:a@b.c', 'external'],
    [local, 'javascript:alert(1)', 'block'],
    [local, 'file:///etc/passwd', 'block'],
    [cloud, 'https://accounts.google.com/o/oauth2', 'stay'],
    [cloud, 'https://infinibotos.com.evil.example', 'external'],
  ])('%#', (cfg, url, want) => expect(navigationPolicy(cfg, url)).toBe(want));

  test('origin and path helpers', () => {
    expect(originOnly('wss://h.example:443/ws')).toBe('https://h.example');
    expect(pathFromUrl(local, 'https://other.example/x')).toBeNull();
    expect(parsePageMessage('{"type":"nav","url":"u"}')).toEqual({ type: 'nav', url: 'u', title: '' });
    expect(parsePageMessage('nope')).toBeNull();
  });
});

describe('credential seed', () => {
  const run = (origin, js) => {
    const store = {};
    // eslint-disable-next-line no-new-func
    new Function('location', 'localStorage', js)({ origin }, { setItem: (k, v) => { store[k] = v; } });
    return store;
  };
  const js = buildBeforeContentJS(`wss://${TS}`, 'sekret', 'password');
  test('written on the gateway itself', () => {
    const s = run(`https://${TS}`, js);
    expect(JSON.parse(s['infinibot.control.settings.v1'])).toEqual({ password: 'sekret', token: '', gatewayUrl: `wss://${TS}` });
    expect(s['infinibot.profiles.gateEnabled.v1']).toBe('0');
  });
  test('never written on any other site', () => {
    expect(run('https://example.com', js)).toEqual({});
    expect(run(`http://${TS}`, js)).toEqual({});
  });
});
