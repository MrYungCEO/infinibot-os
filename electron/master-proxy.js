'use strict';
/**
 * Loopback reverse proxy: http://127.0.0.1:<port> → the federation master.
 *
 * Why: a satellite must show the SAME data as opening the master's Tailscale
 * link. Loading the master's bare http://100.x.y.z:18789 page directly is not
 * a browser secure context (the control UI refuses to connect), so the app
 * serves it from loopback instead. Every HTTP request and WebSocket upgrade is
 * forwarded byte for byte; the only changes are:
 *   - Host is rewritten to the master's host,
 *   - the satellite's signed device credential is added as
 *     x-infinibot-satellite-token (any copy sent by a page is dropped), which
 *     the master accepts in place of per-browser device pairing (the gateway
 *     password is still required — see src/federation/satellite-ui-auth.ts).
 *
 * The proxy only listens on 127.0.0.1 and only ever talks to one origin.
 */
const http = require('http');
const https = require('https');

const TOKEN_HEADER = 'x-infinibot-satellite-token';
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function buildForwardHeaders(incoming, target, token, { upgrade = false } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const key = k.toLowerCase();
    if (key === TOKEN_HEADER || key === 'host') continue;
    if (!upgrade && HOP_BY_HOP.has(key)) continue;
    // The page's loopback origin means nothing to the master; send the master's.
    if (key === 'origin') { out.origin = target.origin; continue; }
    if (key === 'referer') {
      try { const r = new URL(v); out.referer = target.origin + r.pathname + r.search; } catch {/* drop */}
      continue;
    }
    out[key] = v;
  }
  out.host = target.host;
  if (token) out[TOKEN_HEADER] = token;
  return out;
}

/**
 * @param {{ target: string, getToken: () => string|null, log?: (line: string) => void,
 *           timeoutMs?: number }} opts  target = master http(s) origin
 * @returns {Promise<{ port: number, url: string, target: string, close: () => Promise<void>, stats: () => object }>}
 */
function startMasterProxy({ target, getToken, log = () => {}, timeoutMs = 30_000, port: preferredPort = 0 }) {
  const t = new URL(target);
  const lib = t.protocol === 'https:' ? https : http;
  const stats = { requests: 0, upgrades: 0, errors: 0, lastError: null, lastOkAt: 0 };

  const server = http.createServer((req, res) => {
    stats.requests++;
    const up = lib.request(
      {
        protocol: t.protocol,
        hostname: t.hostname,
        port: t.port || (t.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path: req.url,
        headers: buildForwardHeaders(req.headers, t, getToken()),
        timeout: timeoutMs,
      },
      (upRes) => {
        stats.lastOkAt = Date.now();
        const headers = { ...upRes.headers };
        delete headers['transfer-encoding'];
        delete headers.connection;
        res.writeHead(upRes.statusCode || 502, headers);
        upRes.pipe(res);
      },
    );
    up.on('timeout', () => up.destroy(new Error('master timed out')));
    up.on('error', (err) => {
      stats.errors++;
      stats.lastError = String(err.code || err.message);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      }
      res.end(`InfiniBot master unreachable (${stats.lastError})`);
    });
    req.pipe(up);
  });

  server.on('upgrade', (req, socket, head) => {
    stats.upgrades++;
    const up = lib.request({
      protocol: t.protocol,
      hostname: t.hostname,
      port: t.port || (t.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: req.url,
      headers: buildForwardHeaders(req.headers, t, getToken(), { upgrade: true }),
    });
    up.on('upgrade', (upRes, upSocket, upHead) => {
      stats.lastOkAt = Date.now();
      const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage || 'Switching Protocols'}`];
      for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
        lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`);
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upHead && upHead.length) socket.write(upHead);
      if (head && head.length) upSocket.write(head);
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      const done = () => { try { upSocket.destroy(); } catch {/* gone */} try { socket.destroy(); } catch {/* gone */} };
      upSocket.on('error', done);
      socket.on('error', done);
      upSocket.on('close', done);
      socket.on('close', done);
    });
    up.on('response', (upRes) => {
      // The master refused the upgrade: relay its answer and close.
      socket.write(`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage || ''}\r\n\r\n`);
      socket.destroy();
    });
    up.on('error', (err) => {
      stats.errors++;
      stats.lastError = String(err.code || err.message);
      log(`[master-proxy] upgrade failed: ${stats.lastError}`);
      try { socket.destroy(); } catch {/* gone */}
    });
    up.end();
  });

  // A stable port keeps the page's origin (and so its localStorage: theme,
  // layout, saved chats) the same across app launches.
  const listen = (p) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(p, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  return listen(preferredPort).catch((err) => {
    if (!preferredPort) throw err;
    return listen(0);
  }).then(() => new Promise((resolve) => {
    {
      const { port } = server.address();
      log(`[master-proxy] 127.0.0.1:${port} → ${t.origin}`);
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        target: t.origin,
        stats: () => ({ ...stats }),
        close: () => new Promise((r) => { try { server.closeAllConnections?.(); } catch {/* old node */} server.close(() => r()); }),
      });
    }
  }));
}

/** base64(JSON) of the satellite credential token, or null. */
function readCredentialHeader(fs, file) {
  try {
    const cred = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (cred?.token?.satelliteId && cred?.token?.signature) {
      return Buffer.from(JSON.stringify(cred.token), 'utf-8').toString('base64');
    }
  } catch {/* none */}
  return null;
}

module.exports = { startMasterProxy, buildForwardHeaders, readCredentialHeader, TOKEN_HEADER };
