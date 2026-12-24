/** No raw iOS wording on screen, and always one useful button. */
import { classifyWebFailure, webProblem } from '../lib/web-problem';

const ATS = { code: -1022, description: 'The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.' };
const cfg = (fix, limited = true) => ({ base: 'http://100.64.0.7:18789', wsUrl: 'ws://100.64.0.7:18789', limited, fix });

test('the blocked-http error becomes a plain sentence and a fix', () => {
  const kinds = { create: 'setup', unreachable: 'retry', blocked: 'retry', unknown: 'retry' };
  for (const [state, kind] of Object.entries(kinds)) {
    const p = webProblem({ ...ATS, cfg: cfg({ state, message: 'MagicDNS is off.' }) });
    expect(p.title).toBe('Needs a secure address');
    expect(p.action.kind).toBe(kind);
  }
  expect(webProblem({ ...ATS, cfg: cfg({ state: 'blocked', message: 'MagicDNS is off.' }) }).body).toContain('MagicDNS is off.');
});

test('a public http address can only be fixed by changing it', () => {
  const p = webProblem({ ...ATS, cfg: { wsUrl: 'ws://203.0.113.9:18789', limited: true, fix: { state: 'unknown' } } });
  expect(p.action.kind).toBe('connections');
});

test.each([
  [{ code: -1009, description: 'The Internet connection appears to be offline.' }, 'offline', 'You’re offline'],
  [{ code: -1001, description: 'The request timed out.' }, 'timeout', 'Can’t reach your computer'],
  [{ code: -1004, description: 'Could not connect to the server.' }, 'refused', 'Can’t reach your computer'],
  [{ code: -1200, description: 'An SSL error has occurred and a secure connection to the server cannot be made.' }, 'certificate', 'The secure address isn’t ready'],
  [{ code: -2, description: 'net::ERR_CLEARTEXT_NOT_PERMITTED' }, 'insecure', 'Needs a secure address'],
  [{ code: -2, description: 'net::ERR_NAME_NOT_RESOLVED' }, 'notfound', 'Can’t reach your computer'],
  [{ status: 401 }, 'auth', 'Your sign-in wasn’t accepted'],
  [{ status: 502 }, 'server', 'InfiniBot had a problem'],
  [{}, 'unknown', 'Can’t reach your computer'],
])('%j', (e, kind, title) => {
  expect(classifyWebFailure(e)).toBe(kind);
  const p = webProblem({ ...e, cfg: cfg(undefined, false) });
  expect(p.title).toBe(title);
  expect(p.action.label).toBeTruthy();
  if (e.description) expect(`${p.title} ${p.body}`).not.toContain(e.description);
  expect(`${p.title} ${p.body}`).not.toMatch(/Transport Security|net::|resource could not be loaded/);
});
