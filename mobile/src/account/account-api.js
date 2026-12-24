// account-api.js — InfiniBot Cloud account requests from the app (pure; the
// fetch implementation and token are injected; tested in account-api.test.js).
//
//   POST {webUrl}/api/legal/delete-account  { confirm:'DELETE', reason, source }
//        → { ok, request:{ id, requestedAt, completesBy, identityDeleted } }
//   GET  {webUrl}/api/legal/delete-account  → { ok, request|null }
//   POST {webUrl}/api/legal/report          { kind, text, sessionKey, messageId, reason }
//
// App Review 5.1.1(v) (account deletion) and 1.2 (report objectionable
// AI-generated content). Server side: src/saas/legal/account-requests.ts.

export const DELETE_CONFIRM_WORD = 'DELETE';
export const LEGAL_LINKS = {
  privacy: 'https://cloud.infinibotos.com/privacy',
  terms: 'https://cloud.infinibotos.com/terms',
  aiTerms: 'https://cloud.infinibotos.com/ai-terms',
  support: 'https://cloud.infinibotos.com/support',
  deleteInfo: 'https://cloud.infinibotos.com/support#delete-account',
};

export const REPORT_REASONS = [
  { id: 'harmful', label: 'Harmful or dangerous' },
  { id: 'hateful', label: 'Hateful or harassing' },
  { id: 'sexual', label: 'Sexual content' },
  { id: 'false', label: 'False or misleading' },
  { id: 'other', label: 'Something else' },
];

function base(webUrl) {
  const u = String(webUrl || '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(u)) throw new Error('InfiniBot Cloud is not configured in this build.');
  return u;
}

async function call(fetchImpl, url, token, init = {}) {
  if (!token) throw new Error('Sign in to InfiniBot Cloud first.');
  const res = await fetchImpl(url, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok || !body || body.ok === false) {
    throw new Error(body?.error || `InfiniBot Cloud answered ${res.status}.`);
  }
  return body;
}

export function canConfirmDeletion(typed) {
  return String(typed || '').trim().toUpperCase() === DELETE_CONFIRM_WORD;
}

export async function requestAccountDeletion({ webUrl, token, reason = '', source = 'mobile-app', fetchImpl = fetch }) {
  const body = await call(fetchImpl, `${base(webUrl)}/api/legal/delete-account`, token, {
    method: 'POST',
    body: JSON.stringify({ confirm: DELETE_CONFIRM_WORD, reason: String(reason || '').slice(0, 500), source }),
  });
  return body.request;
}

export async function getAccountDeletion({ webUrl, token, fetchImpl = fetch }) {
  const body = await call(fetchImpl, `${base(webUrl)}/api/legal/delete-account`, token, { method: 'GET' });
  return body.request || null;
}

export async function reportContent({ webUrl, token, reason, text, sessionKey, messageId, note = '', fetchImpl = fetch }) {
  if (!REPORT_REASONS.some((r) => r.id === reason)) throw new Error('Pick a reason.');
  const body = await call(fetchImpl, `${base(webUrl)}/api/legal/report`, token, {
    method: 'POST',
    body: JSON.stringify({
      kind: 'ai_message',
      reason,
      text: String(text || '').slice(0, 4000),
      sessionKey: sessionKey ? String(sessionKey).slice(0, 200) : null,
      messageId: messageId ? String(messageId).slice(0, 200) : null,
      note: String(note || '').slice(0, 500),
    }),
  });
  return body.report;
}
