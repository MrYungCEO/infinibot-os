/**
 * Google Calendar from the phone. The gateway keeps the sign-in (the same one
 * the web Schedule page uses) and hands out short-lived access tokens; event
 * calls go straight to Google.
 */
const API = 'https://www.googleapis.com/calendar/v3';
const SCOPES = 'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events';
const enc = encodeURIComponent;
const query = (o) => Object.entries(o).map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');

export function createGoogle(send) {
  let tok = null;
  async function token(force) {
    if (!force && tok && tok.exp > Date.now() + 60000) return tok.value;
    const c = force ? null : await send('calendar.config.get', {});
    if (c?.accessToken && c.tokenExpiry > Date.now() + 60000) tok = { value: c.accessToken, exp: c.tokenExpiry };
    else {
      const r = await send('calendar.token.refresh', {});
      tok = { value: r.accessToken, exp: r.tokenExpiry || Date.now() + 3000000 };
    }
    return tok.value;
  }
  async function call(path, init = {}, retried) {
    const t = await token(retried);
    const res = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${t}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
    if (res.status === 401 && !retried) return call(path, init, true);
    if (res.status === 204) return null;
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error(body?.error?.message || `Google answered ${res.status}`);
      e.code = `GOOGLE_${res.status}`;
      throw e;
    }
    return body;
  }
  const ev = (cal, id = '') => `/calendars/${enc(cal)}/events${id ? `/${enc(id)}` : ''}`;
  const send_ = (path, method, body) => call(path, { method, body: JSON.stringify(body) });
  return {
    forget() { tok = null; },
    calendars: async () => (await call('/users/me/calendarList?maxResults=250')).items || [],
    async events(cal, from, to) {
      const out = [];
      let pageToken;
      do {
        const r = await call(`${ev(cal)}?${query({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', ...(pageToken ? { pageToken } : {}) })}`);
        out.push(...(r.items || []).map((e) => ({ ...e, calendarId: cal })));
        pageToken = r.nextPageToken;
      } while (pageToken && out.length < 10000);
      return out;
    },
    get: (cal, id) => call(ev(cal, id)),
    insert: (cal, body) => send_(ev(cal), 'POST', body),
    patch: (cal, id, body) => send_(ev(cal, id), 'PATCH', body),
    remove: (cal, id) => call(ev(cal, id), { method: 'DELETE' }),
    /** Shift a whole series by minutes; Google keeps the rule and its exceptions. */
    async shiftSeries(cal, id, startMin, durMs) {
      const m = await call(ev(cal, id));
      const s = Date.parse(m.start.dateTime) + startMin * 60000;
      const t = (ms, was) => ({ dateTime: new Date(ms).toISOString(), ...(was.timeZone ? { timeZone: was.timeZone } : {}) });
      return send_(ev(cal, id), 'PATCH', { start: t(s, m.start), end: t(s + durMs, m.end) });
    },
  };
}

export const authUrl = (clientId, redirectUri, state) => `https://accounts.google.com/o/oauth2/v2/auth?${query({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES, access_type: 'offline', prompt: 'consent', state })}`;

/** Accepts the bare code or the whole address the browser ended on. */
export function codeFrom(text) {
  const m = /[?&]code=([^&\s]+)/.exec(text || '');
  return m ? decodeURIComponent(m[1]) : String(text || '').trim();
}
export async function exchangeCode({ code, clientId, clientSecret, redirectUri }) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: query({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.refresh_token) throw new Error(d.error_description || 'Google did not accept that code. Start again.');
  return { accessToken: d.access_token, refreshToken: d.refresh_token, tokenExpiry: Date.now() + (d.expires_in || 3600) * 1000 };
}
