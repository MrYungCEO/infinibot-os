/**
 * Pure helpers for the phone approvals inbox. The gateway's unified approval
 * registry (src/autonomy/approval-registry.ts) is the single source of truth;
 * the phone only mirrors it: approvals.list on connect, approval.requested /
 * approval.resolved WS events while connected, approvals.list {since} on
 * reconnect, and approvals.resolve to decide. No React, no native modules.
 */

export const ACTIONS = ['approve', 'deny', 'redirect', 'approve-always'];

export const VIA_LABEL = {
  telegram: 'Telegram',
  ui: 'the web app',
  mobile: 'the InfiniBot app',
  cli: 'the CLI',
  discord: 'Discord',
  chat: 'chat',
  mcp: 'an MCP client',
  system: 'the system',
};

export function viaLabel(via) {
  return VIA_LABEL[via] || via || 'another surface';
}

/** Keep only records with the fields the screen relies on. */
export function normalizeRecord(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
  return {
    ...r,
    title: r.title || 'Approval required',
    summary: r.summary || '',
    details: r.details || '',
    risk: ['low', 'medium', 'high', 'critical'].includes(r.risk) ? r.risk : 'medium',
    options: Array.isArray(r.options) && r.options.length ? r.options : ['approve', 'deny'],
    status: r.status || 'pending',
    createdAt: Number(r.createdAt) || 0,
    expiresAt: Number(r.expiresAt) || 0,
  };
}

/**
 * Merge records into the map by id. A resolved record always beats a pending
 * one (events can arrive out of order with a list response); otherwise the
 * newer decision wins.
 */
export function mergeRecords(byId, incoming) {
  const next = { ...byId };
  for (const raw of incoming || []) {
    const r = normalizeRecord(raw);
    if (!r) continue;
    const prev = next[r.id];
    if (prev && prev.status !== 'pending' && r.status === 'pending') continue;
    if (prev && prev.status !== 'pending' && r.status !== 'pending' && (prev.decidedAt || 0) > (r.decidedAt || 0)) continue;
    next[r.id] = r;
  }
  return next;
}

/** Pending first (soonest expiry first), then decided (newest first). */
export function sortedLists(byId, now = Date.now()) {
  const all = Object.values(byId);
  const pending = all
    .filter((r) => r.status === 'pending' && !(r.expiresAt && r.expiresAt <= now))
    .sort((a, b) => a.expiresAt - b.expiresAt);
  const done = all
    .filter((r) => !pending.includes(r))
    .sort((a, b) => (b.decidedAt || b.expiresAt || b.createdAt) - (a.decidedAt || a.expiresAt || a.createdAt));
  return { pending, done };
}

function hhmm(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "Approved by @boss via Telegram at 17:52" / "Expired at 18:00 — denied automatically". */
export function outcomeText(r, now = Date.now()) {
  if (!r) return '';
  if (r.status === 'pending') {
    if (r.expiresAt && r.expiresAt <= now) return `Expired at ${hhmm(r.expiresAt)} — denied automatically`;
    return '';
  }
  const at = hhmm(r.decidedAt || r.expiresAt || now);
  if (r.decidedVia === 'system') {
    if (r.reason === 'gateway_restart') return `Closed at ${at} — the gateway restarted before a decision`;
    return `Expired at ${at} — denied automatically`;
  }
  const verb = r.status === 'approved'
    ? (r.action === 'approve-always' ? 'Always allowed' : 'Approved')
    : r.status === 'redirected' ? 'Redirected' : 'Denied';
  const who = r.decidedBy ? ` by ${r.decidedBy}` : '';
  return `${verb}${who} via ${viaLabel(r.decidedVia)} at ${at}`;
}

/** "expires in 4m" / "expires in 1h 05m" / "expired". */
export function countdownText(expiresAt, now = Date.now()) {
  const ms = (expiresAt || 0) - now;
  if (ms <= 0) return 'expired';
  const m = Math.ceil(ms / 60000);
  if (m < 60) return `expires in ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `expires in ${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `expires in ${Math.floor(h / 24)}d`;
}

/** Buttons for a pending record, in display order. */
export function actionsFor(r) {
  if (!r || r.status !== 'pending') return [];
  const opts = new Set(r.options || []);
  const out = ['approve', 'deny'];
  if (opts.has('redirect')) out.push('redirect');
  if (opts.has('approve-always')) out.push('approve-always');
  return out;
}

export const ACTION_LABEL = { approve: 'Approve', deny: 'Deny', redirect: 'Redirect', 'approve-always': 'Always allow' };

/**
 * What to tell the user after approvals.resolve. `kind`:
 *   ok        — your decision applied (or was already yours: duplicate)
 *   lost      — someone else decided first
 *   expired   — too late; nothing applied
 *   invalid   — fix the input (redirect without text, option not offered)
 *   denied    — not allowed (policy)
 *   gone      — the request no longer exists
 */
export function resolveOutcome(res, action) {
  if (res && res.ok) {
    const label = { approve: 'Approved', deny: 'Denied', redirect: 'Redirected', 'approve-always': 'Always allowed' }[action] || 'Done';
    return { kind: 'ok', text: res.duplicate ? `${label} (already recorded)` : label };
  }
  const err = res && res.error;
  const text = (res && res.message) || null;
  if (err === 'already_resolved') return { kind: 'lost', text: text || 'Someone already decided this request.' };
  if (err === 'expired') return { kind: 'expired', text: text || 'This request expired; your decision was not applied.' };
  if (err === 'note_required' || err === 'option_not_allowed') return { kind: 'invalid', text: text || 'That option is not available.' };
  if (err === 'not_authorized') return { kind: 'denied', text: text || "You can't approve this request." };
  if (err === 'not_found') return { kind: 'gone', text: text || 'This approval no longer exists.' };
  return { kind: 'error', text: text || 'Could not send your decision.' };
}

/** True when a queued decision should be retried later (transport failure only). */
export function isRetryable(outcome) {
  return outcome.kind === 'error';
}

// ── offline decision queue (pure ops; persistence lives in approval-queue.js) ──

/** One pending decision per approval: the newest tap wins locally. */
export function enqueueDecision(queue, d, now = Date.now()) {
  if (!d || !d.id || !ACTIONS.includes(d.action)) return queue || [];
  const rest = (queue || []).filter((q) => q.id !== d.id);
  return [...rest, { id: d.id, action: d.action, note: d.note || undefined, at: now, tries: 0 }];
}

/** Drop decisions older than a week (the server rejects them as expired anyway). */
export function pruneQueue(queue, now = Date.now()) {
  return (queue || []).filter((q) => now - (q.at || 0) < 7 * 24 * 3600 * 1000 && (q.tries || 0) < 20);
}
