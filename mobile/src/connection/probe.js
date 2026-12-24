/**
 * probeGateway — open a throwaway WebSocket, perform the `connect` handshake
 * with the given auth block, and report whether the gateway admits us. Used
 * by the connection chooser so a profile is only saved once it really works
 * (right port, right secret, reachable over LAN/Tailscale).
 */
import { PROTOCOL_VERSION, CLIENT_INFO } from '../constants/gateway';
import { classifyConnectFailure } from './connection-logic';
import { classifyReachFailure, describeReachFailure } from './gateway-candidates';

export function probeGateway(url, auth, { timeoutMs = 9000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve) => {
    let ws;
    let done = false;
    let sent = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws && ws.close(); } catch {}
      resolve(out);
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: describeReachFailure([{ url, reason: classifyReachFailure('', { timedOut: true, opened: sent }) }]) }),
      timeoutMs,
    );
    try {
      ws = new WebSocketImpl(url);
    } catch (e) {
      finish({ ok: false, error: e?.message || 'Invalid address' });
      return;
    }
    const id = `probe-${Date.now()}`;
    const sendConnect = () => {
      if (sent || !ws || ws.readyState !== 1) return;
      sent = true;
      ws.send(JSON.stringify({
        type: 'req',
        id,
        method: 'connect',
        params: {
          minProtocol: PROTOCOL_VERSION,
          maxProtocol: PROTOCOL_VERSION,
          client: CLIENT_INFO,
          caps: [],
          locale: 'en-US',
          ...(auth ? { auth } : {}),
        },
      }));
    };
    ws.onopen = () => setTimeout(sendConnect, 250);
    ws.onmessage = (ev) => {
      let f;
      try { f = JSON.parse(ev.data); } catch { return; }
      if (f?.type === 'event' && f.event === 'connect.challenge') sendConnect();
      if (f?.type !== 'res' || f.id !== id) return;
      if (f.ok && f.payload?.type === 'hello-ok') {
        finish({ ok: true, server: f.payload.server || null, methods: f.payload.features?.methods || [] });
      } else {
        const msg = f.error?.message || f.payload?.error || 'The gateway refused the connection';
        const failure = classifyConnectFailure({ message: msg, code: f.error?.code, details: f.error?.details });
        const error = failure.kind === 'auth'
          ? `Wrong ${failure.authMode || 'password or token'} — the gateway rejected it (${msg}).`
          : failure.kind === 'pairing'
            ? `This device needs approval on the gateway first (${msg}).`
            : msg;
        finish({ ok: false, error, code: f.error?.code, failure });
      }
    };
    ws.onerror = (e) => finish({ ok: false, error: describeReachFailure([{ url, reason: classifyReachFailure(e?.message) }]) });
    ws.onclose = (e) => {
      if (!done) finish({ ok: false, error: e?.reason ? `Connection closed: ${e.reason}` : `Connection closed by ${url}.` });
    };
  });
}

/**
 * Does an InfiniBot gateway answer at `url`? Opens a socket and waits for the
 * gateway's own greeting (`connect.challenge`) without sending a credential, so
 * several addresses can be tried at once without using up the gateway's
 * failed-login allowance.
 * @returns {{ ok:true, url } | { ok:false, url, reason, detail }}
 */
export function reachGateway(url, { timeoutMs = 7000, WebSocketImpl = globalThis.WebSocket } = {}) {
  return new Promise((resolve) => {
    let ws;
    let done = false;
    let opened = false;
    const finish = (out) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws && ws.close(); } catch {}
      resolve({ url, ...out });
    };
    const fail = (detail, opts) => finish({ ok: false, reason: classifyReachFailure(detail, { opened, ...opts }), detail: String(detail || '') });
    const timer = setTimeout(() => fail('', { timedOut: true }), timeoutMs);
    try {
      ws = new WebSocketImpl(url);
    } catch (e) {
      fail(e?.message);
      return;
    }
    ws.onopen = () => { opened = true; };
    ws.onmessage = (ev) => {
      let f;
      try { f = JSON.parse(ev.data); } catch { return; }
      if (f?.type === 'event' && f.event === 'connect.challenge') finish({ ok: true });
    };
    ws.onerror = (e) => fail(e?.message);
    ws.onclose = (e) => fail(e?.reason);
  });
}

/**
 * Try every candidate at once and return the most preferred one that answers.
 * Once any address answers, better-ranked ones get `graceMs` more to do so.
 * @returns {{ ok:true, url, alive:string[] } | { ok:false, error, attempts }}
 */
export async function findGateway(candidates, { graceMs = 1500, ...opts } = {}) {
  if (!candidates?.length) return { ok: false, error: 'Enter your gateway address.', attempts: [] };
  const results = new Array(candidates.length).fill(null);
  await new Promise((resolve) => {
    let left = candidates.length;
    let grace = null;
    const check = () => {
      const best = results.findIndex((r) => r?.ok);
      const settled = best >= 0 && results.slice(0, best).every(Boolean);
      if (left === 0 || settled) { clearTimeout(grace); resolve(); } else if (best >= 0 && !grace) grace = setTimeout(resolve, graceMs);
    };
    candidates.forEach((url, i) => {
      reachGateway(url, opts).then((r) => { results[i] = r; left -= 1; check(); });
    });
  });
  const alive = results.filter((r) => r?.ok).map((r) => r.url);
  if (alive.length) return { ok: true, url: alive[0], alive };
  const attempts = results.filter(Boolean);
  return { ok: false, error: describeReachFailure(attempts), attempts };
}
