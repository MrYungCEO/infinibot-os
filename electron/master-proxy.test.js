import { describe, expect, it } from 'vitest';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startMasterProxy, buildForwardHeaders, TOKEN_HEADER } = require('./master-proxy.js');
const { WebSocketServer, WebSocket } = require('ws');

function upstream() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`hello ${req.url}`);
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    seen.push({ ws: true, headers: req.headers });
    ws.on('message', (m) => ws.send(`echo:${m}`));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, wss, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

describe('master-proxy', () => {
  it('rewrites host/origin and replaces any page-sent credential', () => {
    const t = new URL('http://100.88.1.2:18789');
    const h = buildForwardHeaders({ host: '127.0.0.1:5', origin: 'http://127.0.0.1:5', [TOKEN_HEADER]: 'forged', cookie: 'a=b' }, t, 'real');
    expect(h.host).toBe('100.88.1.2:18789');
    expect(h.origin).toBe('http://100.88.1.2:18789');
    expect(h[TOKEN_HEADER]).toBe('real');
    expect(h.cookie).toBe('a=b');
    const none = buildForwardHeaders({ [TOKEN_HEADER]: 'forged' }, t, null);
    expect(none[TOKEN_HEADER]).toBeUndefined();
  });

  it('proxies HTTP and WebSocket traffic to the master with the satellite credential', async () => {
    const up = await upstream();
    const proxy = await startMasterProxy({ target: up.url, getToken: () => 'TOKEN123' });
    try {
      const body = await (await fetch(`${proxy.url}/health?x=1`, { headers: { [TOKEN_HEADER]: 'forged' } })).text();
      expect(body).toBe('hello /health?x=1');
      expect(up.seen[0].headers[TOKEN_HEADER]).toBe('TOKEN123');
      expect(up.seen[0].headers.host).toBe(new URL(up.url).host);

      const ws = new WebSocket(proxy.url.replace('http', 'ws') + '/', { headers: { origin: proxy.url } });
      const reply = await new Promise((resolve, reject) => {
        ws.on('open', () => ws.send('ping'));
        ws.on('message', (m) => resolve(String(m)));
        ws.on('error', reject);
      });
      expect(reply).toBe('echo:ping');
      const wsSeen = up.seen.find((s) => s.ws);
      expect(wsSeen.headers[TOKEN_HEADER]).toBe('TOKEN123');
      expect(wsSeen.headers.origin).toBe(up.url);
      ws.close();
    } finally {
      await proxy.close();
      up.wss.close();
      up.server.closeAllConnections?.();
      up.server.close();
    }
  });

  it('answers 502 when the master is down and reuses a preferred port', async () => {
    const proxy = await startMasterProxy({ target: 'http://127.0.0.1:9', getToken: () => null });
    const res = await fetch(`${proxy.url}/`);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('master unreachable');
    const port = proxy.port;
    await proxy.close();
    const again = await startMasterProxy({ target: 'http://127.0.0.1:9', getToken: () => null, port });
    expect(again.port).toBe(port);
    await again.close();
  });
});
