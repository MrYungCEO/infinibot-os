import { canConfirmDeletion, requestAccountDeletion, getAccountDeletion, reportContent, LEGAL_LINKS } from '../account/account-api';

function fakeFetch(status, body) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return { ok: status < 400, status, json: async () => body }; };
  fn.calls = calls;
  return fn;
}

test('typed confirmation', () => {
  expect(canConfirmDeletion('DELETE')).toBe(true);
  expect(canConfirmDeletion(' delete ')).toBe(true);
  expect(canConfirmDeletion('DEL')).toBe(false);
  expect(canConfirmDeletion('')).toBe(false);
});

test('requestAccountDeletion posts the confirmation with the bearer token', async () => {
  const f = fakeFetch(200, { ok: true, request: { id: 'r1', completesBy: '2026-12-10T00:00:00Z', identityDeleted: true } });
  const r = await requestAccountDeletion({ webUrl: 'https://cloud.infinibotos.com/', token: 'tok', fetchImpl: f, source: 'mobile-ios' });
  expect(r).toMatchObject({ id: 'r1', identityDeleted: true });
  expect(f.calls[0].url).toBe('https://cloud.infinibotos.com/api/legal/delete-account');
  expect(f.calls[0].init.method).toBe('POST');
  expect(f.calls[0].init.headers.authorization).toBe('Bearer tok');
  expect(JSON.parse(f.calls[0].init.body)).toMatchObject({ confirm: 'DELETE', source: 'mobile-ios' });
});

test('errors surface the server message; no token / no https refuse', async () => {
  await expect(requestAccountDeletion({ webUrl: 'https://x.test', token: 't', fetchImpl: fakeFetch(403, { ok: false, error: 'nope' }) })).rejects.toThrow('nope');
  await expect(requestAccountDeletion({ webUrl: 'https://x.test', token: null, fetchImpl: fakeFetch(200, {}) })).rejects.toThrow(/Sign in/);
  await expect(requestAccountDeletion({ webUrl: 'http://x.test', token: 't', fetchImpl: fakeFetch(200, {}) })).rejects.toThrow(/not configured/);
});

test('getAccountDeletion returns the pending request or null', async () => {
  expect(await getAccountDeletion({ webUrl: 'https://x.test', token: 't', fetchImpl: fakeFetch(200, { ok: true, request: null }) })).toBe(null);
});

test('reportContent validates the reason and trims the text', async () => {
  await expect(reportContent({ webUrl: 'https://x.test', token: 't', reason: 'bogus', fetchImpl: fakeFetch(200, { ok: true }) })).rejects.toThrow(/reason/);
  const f = fakeFetch(200, { ok: true, report: { id: 7 } });
  const r = await reportContent({ webUrl: 'https://x.test', token: 't', reason: 'harmful', text: 'x'.repeat(5000), messageId: 'm1', fetchImpl: f });
  expect(r).toEqual({ id: 7 });
  const body = JSON.parse(f.calls[0].init.body);
  expect(body).toMatchObject({ kind: 'ai_message', reason: 'harmful', messageId: 'm1' });
  expect(body.text.length).toBe(4000);
});

test('legal links are https on the cloud domain', () => {
  for (const u of Object.values(LEGAL_LINKS)) expect(u).toMatch(/^https:\/\/cloud\.infinibotos\.com\//);
});
