/** The https name of the gateway we are signed in to, and proof that it is the same one. */
import { findSecureAddress, isPrivateHost, secureTailnetUrl, setUpSecureAddress } from '../connection/secure-address';
import { resolveWebBase } from '../lib/web-base';

const NAME = 'box.tail1234.ts.net';
const WSS = `wss://${NAME}`;
const reachable = (...ok) => jest.fn(async (url) => ({ url, ok: ok.includes(url) }));
const status = (over = {}) => ({ dnsName: NAME, gatewayPort: 18789, nextStep: 'ready', message: '', gatewayMapping: { path: '/', url: `https://${NAME}` }, ...over });
const rpc = (map) => jest.fn(async (m) => { if (!(m in map)) throw new Error('unknown method'); return map[m]; });

test('only https names inside a tailnet count', () => {
  expect(secureTailnetUrl(`https://${NAME}`)).toBe(WSS);
  expect(secureTailnetUrl(`https://${NAME}:8443/`)).toBe(`${WSS}:8443`);
  for (const bad of [`http://${NAME}`, 'https://evil.example', 'https://box.ts.net.evil.example', 'https://100.64.0.7', 'https://ts.net', '', null, 'https://evil.example/#.ts.net', `https://user@evil.example/${NAME}`]) {
    expect(secureTailnetUrl(bad)).toBeNull();
  }
});

test('the signed-in gateway names its own Serve link, and it must answer', async () => {
  const sendReq = rpc({ 'network.tailscale.remote.status': status() });
  expect(await findSecureAddress({ sendReq, reach: reachable(WSS) })).toMatchObject({ state: 'ready', url: WSS });
  expect(await findSecureAddress({ sendReq, reach: reachable() })).toMatchObject({ state: 'unreachable', url: WSS });
});

test('a link to something else on that computer is not this gateway', async () => {
  const other = status({ gatewayMapping: null, mappings: [{ path: '/', url: `https://${NAME}`, target: 'http://127.0.0.1:3000' }], nextStep: 'create' });
  const reach = reachable(WSS);
  expect(await findSecureAddress({ sendReq: rpc({ 'network.tailscale.remote.status': other }), reach })).toMatchObject({ state: 'create' });
  expect(reach).not.toHaveBeenCalled();
});

test('the pairing code’s own https address is used without asking', async () => {
  const sendReq = jest.fn();
  expect(await findSecureAddress({ altUrls: ['ws://100.64.0.7:18789', WSS], sendReq, reach: reachable(WSS) })).toEqual({ state: 'ready', url: WSS });
  expect(sendReq).not.toHaveBeenCalled();
});

test('says what is missing on the computer, and copes with an older gateway', async () => {
  const blocked = status({ gatewayMapping: null, nextStep: 'https', message: 'HTTPS certificates are off for your tailnet.' });
  expect(await findSecureAddress({ sendReq: rpc({ 'network.tailscale.remote.status': blocked }), reach: reachable() }))
    .toMatchObject({ state: 'blocked', message: 'HTTPS certificates are off for your tailnet.' });
  expect(await findSecureAddress({ sendReq: rpc({}), reach: reachable() })).toEqual({ state: 'unknown' });
  expect(await findSecureAddress({ sendReq: () => new Promise(() => {}), reach: reachable(), timeoutMs: 5 })).toEqual({ state: 'unknown' });
});

test('one tap sets it up, and waits for the first certificate', async () => {
  let n = 0;
  const reach = jest.fn(async () => ({ ok: ++n > 1 }));
  const sendReq = rpc({ 'network.tailscale.remote.create': { url: `https://${NAME}`, httpsPort: 443 } });
  expect(await setUpSecureAddress({ sendReq, reach, pauseMs: 1 })).toEqual({ ok: true, url: WSS });
  expect(await setUpSecureAddress({ sendReq: rpc({ 'network.tailscale.remote.create': { url: 'https://evil.example' } }), reach })).toMatchObject({ ok: false });
  expect(await setUpSecureAddress({ sendReq: rpc({}), reach })).toMatchObject({ ok: false, error: 'unknown method' });
});

test('the credential never goes to an address before it is checked, or in the check', async () => {
  const headers = { Authorization: 'Bearer sekret' };
  const base = 'http://100.64.0.7:18789';
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url, init.headers]); return { ok: true, json: async () => ({ tailnetUrl: `https://${NAME}` }) }; };
  // An older gateway: only the pairing page knows the name.
  const got = await resolveWebBase({ wsUrl: 'ws://100.64.0.7:18789', headers, fetchImpl, sendReq: rpc({}), reach: reachable(WSS) });
  expect(got).toMatchObject({ base: `https://${NAME}`, secureUrl: WSS, limited: false });
  expect(calls.map(([u]) => u)).toEqual([`${base}/api/pairing/info`]);
  // Nobody answers there: the page stays on the saved address.
  const no = await resolveWebBase({ wsUrl: 'ws://100.64.0.7:18789', headers, fetchImpl, sendReq: rpc({}), reach: reachable() });
  expect(no).toMatchObject({ base, limited: true, fix: { state: 'unreachable' } });
  expect(calls.every(([u]) => u.startsWith(base))).toBe(true);
});

test('private addresses', () => {
  for (const h of ['10.0.0.5', '172.20.1.1', '192.168.1.2', '100.64.0.7', '127.0.0.1', 'localhost', 'my-pc', 'my-pc.local', NAME, '[fd7a:115c:a1e0::1]', '[::1]']) expect([h, isPrivateHost(h)]).toEqual([h, true]);
  for (const h of ['8.8.8.8', '100.128.0.1', '172.32.0.1', 'example.com', '[2001:db8::1]', '']) expect([h, isPrivateHost(h)]).toEqual([h, false]);
});
