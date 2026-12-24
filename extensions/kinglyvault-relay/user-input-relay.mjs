// ask_user questions and request_secret modals for KinglyVault's AI Chat.
//
// The SAME requests InfiniBot's own chat shows (src/user-input/registry.ts,
// ui/src/ui/user-input/*) reach KV over relay actions KV already accepts, so no
// KV server deploy is needed:
//
//   cli.sessions.history  id cs_ib<24 hex>  → result.pending = this chat's
//                         open questions / secret requests (no values, ever)
//   cli.sessions.send     id cs_ibq<24 hex> → answer one of them; `message` is
//                         JSON: { op: "answer", answer }
//                               { op: "decline" }
//                               { op: "secret", sealed: { epk, iv, ct }, validate? }
//
// Secrets: KV's servers store every envelope's params, so a key must never be
// in one in the clear. Each pending secret request carries `seal`: this
// InfiniBot's ECDH P-256 public key. The member's browser derives an AES-GCM
// key from a fresh ephemeral key pair and encrypts the value (additional data =
// the request's cs_ibq… alias), so KV only ever stores ciphertext and a sealed
// value only opens for the request it was typed into. Here it is decrypted in
// memory, written straight to the existing store via user_input.provide_secret,
// and the result carries references only. The private key never leaves this
// process and is not extractable.

import { createHash, webcrypto } from 'node:crypto';

export const IB_INPUT_ALIAS_PREFIX = 'cs_ibq';
const subtle = webcrypto.subtle;
const PROMPT_MAX = 2_000;
const SECRET_MAX = 16_384;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Stable short id KV uses for a pending request (cli.sessions.send id). */
export function inputAlias(requestId) {
  return `${IB_INPUT_ALIAS_PREFIX}${sha(`ibuin:${requestId}`).slice(0, 24)}`;
}

export function isInputAlias(id) {
  return typeof id === 'string' && /^cs_ibq[0-9a-f]{24}$/.test(id);
}

const b64 = (buf) => Buffer.from(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(String(s || ''), 'base64'));

let keyPair = null;
let publicSpki = null;

async function sealKey() {
  if (!keyPair) {
    keyPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
    publicSpki = b64(await subtle.exportKey('spki', keyPair.publicKey));
  }
  return { keyPair, publicSpki };
}

/** What KV needs to seal a secret for this InfiniBot. */
export async function sealInfo() {
  const { publicSpki: key } = await sealKey();
  return { alg: 'ECDH-P256/AES-256-GCM', key };
}

/**
 * Seal `value` for a public key from sealInfo(). This is exactly what the KV
 * browser does (src/lib/ibSeal.ts); used by tests and the CLI self-check.
 */
export async function sealSecret(spkiB64, aad, value) {
  const pub = await subtle.importKey('spki', unb64(spkiB64), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
  const aes = await subtle.deriveKey({ name: 'ECDH', public: pub }, eph.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, aes, new TextEncoder().encode(value));
  return { epk: b64(await subtle.exportKey('spki', eph.publicKey)), iv: b64(iv), ct: b64(ct) };
}

/** Decrypt a sealed secret for the request alias `aad`. Throws a fixed message (never echoes input). */
export async function openSealed(sealed, aad) {
  try {
    const { keyPair: kp } = await sealKey();
    const epk = await subtle.importKey('spki', unb64(sealed?.epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const aes = await subtle.deriveKey({ name: 'ECDH', public: epk }, kp.privateKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed?.iv), additionalData: new TextEncoder().encode(aad) }, aes, unb64(sealed?.ct));
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error('That key could not be read here. Reopen the chat and try again.');
  }
}

const clip = (s, n) => (typeof s === 'string' ? (s.length > n ? `${s.slice(0, n)}…` : s) : '');

/** A registry record → what KV renders (no result values, no internals). */
export function pendingView(rec, seal) {
  if (!rec || typeof rec !== 'object' || rec.status !== 'pending') return null;
  if (rec.kind !== 'question' && rec.kind !== 'secret') return null;
  const base = {
    id: inputAlias(rec.id),
    kind: rec.kind,
    title: clip(rec.title, 200),
    prompt: clip(rec.prompt, PROMPT_MAX),
    from: rec.requester?.label || rec.requester?.agentId || null,
    createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : null,
    expiresAt: typeof rec.expiresAt === 'number' ? rec.expiresAt : null,
  };
  if (rec.kind === 'question') {
    const q = rec.question || { type: 'text' };
    return {
      ...base,
      question: {
        type: ['text', 'single', 'multi', 'confirm'].includes(q.type) ? q.type : 'text',
        options: Array.isArray(q.options)
          ? q.options.slice(0, 40).map((o) => ({ value: String(o.value), ...(o.label ? { label: String(o.label) } : {}), ...(o.description ? { description: clip(String(o.description), 300) } : {}) }))
          : [],
        ...(q.default !== undefined ? { default: q.default } : {}),
        ...(q.placeholder ? { placeholder: clip(q.placeholder, 200) } : {}),
        ...(q.multiline ? { multiline: true } : {}),
        ...(q.allowOther ? { allowOther: true } : {}),
      },
    };
  }
  const s = rec.secret || {};
  return {
    ...base,
    secret: {
      target: s.target === 'named' ? 'named' : 'provider',
      ...(s.provider ? { provider: String(s.provider) } : {}),
      ...(s.name ? { name: String(s.name) } : {}),
      ...(s.envVar ? { envVar: String(s.envVar) } : {}),
      ...(s.hint ? { hint: clip(s.hint, 300) } : {}),
      ...(typeof s.helpUrl === 'string' && s.helpUrl.startsWith('https://') ? { helpUrl: s.helpUrl } : {}),
      ...(s.validate ? { validate: true } : {}),
    },
    seal,
  };
}

let aliasToId = new Map();

/** Open requests that belong to `sessionKey` (or to its agent with no session), newest last. */
export async function pendingForSession(gw, sessionKey) {
  const res = await gw.request('user_input.list', { status: 'pending', limit: 100 }, { timeoutMs: 15_000 });
  const agentId = /^agent:([^:]+):/.exec(sessionKey)?.[1] ?? null;
  const recs = (Array.isArray(res?.requests) ? res.requests : []).filter((r) => {
    const rk = r?.requester?.sessionKey;
    return rk === sessionKey || (!rk && agentId && r?.requester?.agentId === agentId);
  });
  if (!recs.length) return [];
  const seal = recs.some((r) => r.kind === 'secret') ? await sealInfo() : null;
  const out = [];
  for (const r of recs.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))) {
    const v = pendingView(r, seal);
    if (!v) continue;
    aliasToId.set(v.id, { id: r.id, kind: r.kind, sessionKey });
    out.push(v);
  }
  return out;
}

async function resolveInput(gw, alias) {
  if (aliasToId.has(alias)) return aliasToId.get(alias);
  const res = await gw.request('user_input.list', { status: 'pending', limit: 200 }, { timeoutMs: 15_000 });
  for (const r of Array.isArray(res?.requests) ? res.requests : []) {
    if (r?.id) aliasToId.set(inputAlias(r.id), { id: r.id, kind: r.kind, sessionKey: r.requester?.sessionKey ?? null });
  }
  return aliasToId.get(alias) ?? null;
}

function parseOp(message) {
  try {
    const j = JSON.parse(String(message || ''));
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}

/** Shown in the local audit log instead of the raw params: never the value or its ciphertext. */
export function redactInputParams(params) {
  const op = parseOp(params?.message);
  return { id: params?.id, kind: params?.kind, op: op?.op ?? 'invalid', ...(op?.op === 'secret' ? { sealed: '[redacted]' } : {}) };
}

/**
 * cli.sessions.send for a cs_ibq… alias: answer / decline / store a secret.
 * `isReachable(sessionKey)` must say whether that session is one KV may reach.
 * Returns references only.
 */
export async function answerInput(gw, alias, message, { isReachable = () => true } = {}) {
  const hit = await resolveInput(gw, alias);
  if (!hit) throw new Error('That question was already answered or has expired.');
  if (hit.sessionKey && !isReachable(hit.sessionKey)) throw new Error('That question belongs to a chat KinglyVault cannot open.');
  const op = parseOp(message);
  if (!op || typeof op.op !== 'string') throw new Error('That answer could not be read.');
  if (op.op === 'decline') {
    await gw.request('user_input.cancel', { id: hit.id, reason: 'declined by the user' }, { timeoutMs: 15_000 });
    aliasToId.delete(alias);
    return { ok: true, status: 'cancelled', text: '' };
  }
  if (op.op === 'answer') {
    if (hit.kind !== 'question') throw new Error('That request needs a key, not an answer.');
    const a = op.answer;
    const answer = Array.isArray(a) ? a.map((x) => String(x).slice(0, 2_000)).slice(0, 40) : String(a ?? '').slice(0, 8_000);
    const rec = await gw.request('user_input.answer', { id: hit.id, answer }, { timeoutMs: 15_000 });
    aliasToId.delete(alias);
    return { ok: true, status: rec?.status ?? 'answered', text: '' };
  }
  if (op.op === 'secret') {
    if (hit.kind !== 'secret') throw new Error('That question needs an answer, not a key.');
    let value = await openSealed(op.sealed, alias);
    if (!value.trim() || value.length > SECRET_MAX) {
      value = '';
      throw new Error('That key is empty or too long.');
    }
    try {
      const r = await gw.request(
        'user_input.provide_secret',
        { id: hit.id, value, ...(typeof op.validate === 'boolean' ? { validate: op.validate } : {}) },
        { timeoutMs: 45_000 },
      );
      if (r && r.ok === false) return { ok: false, rejected: !!r.rejected, error: r.rejected ? 'That key did not pass the check. Nothing was saved.' : 'The key was not saved.', text: '' };
      aliasToId.delete(alias);
      const res = r?.record?.result || {};
      return {
        ok: true,
        status: 'stored',
        ...(res.profileId ? { profileId: res.profileId } : {}),
        ...(res.ref ? { ref: res.ref } : {}),
        ...(res.validated ? { validated: true } : {}),
        text: '',
      };
    } catch {
      // Gateway errors are rebuilt from fixed strings so a provider echo can't leak the key.
      throw new Error('The key was not saved. Try again from InfiniBot if this keeps happening.');
    } finally {
      value = '';
    }
  }
  throw new Error('That answer could not be read.');
}

/** Tests only. */
export function resetUserInputRelay() {
  aliasToId = new Map();
  keyPair = null;
  publicSpki = null;
}
