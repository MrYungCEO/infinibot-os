/**
 * Business hub: formatting, periods and the exact RPC payloads the web hub
 * (ui/src/ui/views/business-hub) sends. Pure, so every write is unit tested.
 * All amounts are integer cents unless a name says otherwise.
 */
import { DAY_MS } from './hq-model';

// Intl's compact notation and signDisplay are missing on some Hermes builds,
// so money is formatted by hand.
const SYMBOL = { USD: '$', EUR: '€', GBP: '£', CAD: 'CA$', AUD: 'A$', JPY: '¥', INR: '₹' };
const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function compactNumber(v) {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    if (v >= size) return `${String(Number((v / size).toFixed(v / size >= 100 ? 0 : 1)))}${unit}`;
  }
  return String(v);
}
// One switch for every amount on the page, sheets included: a figure that
// stays visible in a detail sheet would defeat hiding it.
let hidden = false;
export const setMoneyHidden = (on) => { hidden = Boolean(on); };
export function money(cents, currency = 'USD', { compact = false } = {}) {
  if (hidden) return '••••';
  const v = (Number(cents) || 0) / 100;
  const abs = Math.abs(v);
  const cur = String(currency || 'USD').toUpperCase();
  const sign = v < 0 ? '-' : '';
  const sym = SYMBOL[cur] || `${cur} `;
  if (compact && abs >= 10_000) return `${sign}${sym}${compactNumber(abs)}`;
  const digits = compact || abs >= 1000 || Number.isInteger(abs) ? 0 : 2;
  const [whole, frac] = abs.toFixed(digits).split('.');
  return `${sign}${sym}${group(whole)}${frac ? `.${frac}` : ''}`;
}
export const dollars = (v, currency) => money(Math.round((Number(v) || 0) * 100), currency);
export const num = (n) => group(String(Math.round(Number(n) || 0)));
export function pct(ratio, digits = 0) {
  return ratio === null || ratio === undefined || !Number.isFinite(ratio) ? '—' : `${(ratio * 100).toFixed(digits)}%`;
}
/** Relative change vs the previous period, or null when there is no baseline. */
export function delta(cur, prev) {
  if (prev === null || prev === undefined) return null;
  if (!prev) return cur ? null : 0;
  return (cur - prev) / Math.abs(prev);
}
export function date(ms, withTime = false) {
  if (!ms) return '—';
  const d = new Date(ms);
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  if (withTime) Object.assign(opts, { hour: 'numeric', minute: '2-digit' });
  return withTime ? d.toLocaleString(undefined, opts) : d.toLocaleDateString(undefined, opts);
}
export function relTime(ms, now = Date.now()) {
  if (!ms) return '—';
  const diff = now - ms;
  const abs = Math.abs(diff);
  const f = (n, u) => (diff < 0 ? `in ${n}${u}` : `${n}${u} ago`);
  if (abs < 60_000) return diff < 0 ? 'soon' : 'just now';
  if (abs < 3_600_000) return f(Math.round(abs / 60_000), 'm');
  if (abs < DAY_MS) return f(Math.round(abs / 3_600_000), 'h');
  if (abs < 30 * DAY_MS) return f(Math.round(abs / DAY_MS), 'd');
  return date(ms);
}
/** The web stores picked days at local noon so no timezone moves them. */
export function fromDay(day) {
  if (!day) return null;
  const t = Date.parse(`${day}T12:00:00`);
  return Number.isFinite(t) ? t : null;
}
export function toDay(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** Typed money to cents; null when it is not a plain positive number. */
export function parseMoney(text) {
  const s = String(text ?? '').replace(/[$,\s]/g, '');
  if (!s) return 0;
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}

// ── Periods ───────────────────────────────────────────────────────
export const PERIODS = [
  { key: 'today', label: 'Today', days: 0 },
  { key: '7d', label: '7 days', days: 7 },
  { key: '30d', label: '30 days', days: 30 },
  { key: '90d', label: '90 days', days: 90 },
  { key: 'ytd', label: 'This year' },
  { key: '365d', label: '12 months', days: 365 },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];
export function periodRange(period, custom, now = Date.now()) {
  if (period === 'today') return { from: new Date(now).setHours(0, 0, 0, 0), to: now };
  if (period === 'ytd') return { from: new Date(new Date(now).getFullYear(), 0, 1).getTime(), to: now };
  if (period === 'custom' && custom?.from < custom?.to) return { from: custom.from, to: custom.to };
  const days = PERIODS.find((p) => p.key === period)?.days;
  return days ? { from: now - days * DAY_MS, to: now } : { from: 0, to: now };
}
export function periodLabel(period, custom) {
  if (period === 'custom' && custom?.from) return `${date(custom.from)} – ${date(custom.to)}`;
  return PERIODS.find((p) => p.key === period)?.label || '';
}

// ── Labels ────────────────────────────────────────────────────────
export const LIFECYCLE_LABEL = { subscriber: 'Subscriber', lead: 'Lead', qualified: 'Qualified', customer: 'Customer', churned: 'Churned' };
export const ACTIVITY_LABEL = {
  created: 'Created', updated: 'Updated', note: 'Note', merge: 'Merged', 'stage.changed': 'Stage', 'form.submitted': 'Form',
  'page.viewed': 'Visit', 'email.sent': 'Email sent', 'email.opened': 'Opened', 'email.clicked': 'Clicked', 'email.replied': 'Replied',
  'email.bounced': 'Bounced', 'email.unsubscribed': 'Unsubscribed', payment: 'Payment', 'leadgen.imported': 'Lead found',
  'client.linked': 'Client', 'deal.won': 'Won', 'import.undone': 'Import undone',
};
export const ACTIVITY_ICON = {
  created: 'add-circle-outline', note: 'create-outline', merge: 'git-merge-outline', 'stage.changed': 'swap-horizontal-outline',
  'form.submitted': 'document-text-outline', 'page.viewed': 'eye-outline', payment: 'card-outline', 'deal.won': 'trophy-outline',
  'client.linked': 'person-add-outline', 'email.bounced': 'alert-circle-outline', 'leadgen.imported': 'search-outline',
};
export const activityIcon = (type) => ACTIVITY_ICON[type] || (String(type).startsWith('email.') ? 'mail-outline' : 'pulse-outline');
export const activityTone = (type) =>
  ['payment', 'deal.won', 'client.linked'].includes(type) ? 'success' : ['email.bounced', 'email.unsubscribed'].includes(type) ? 'danger' : 'primary';
export const FIELD_LABEL = {
  valueCents: 'Deal value', contactId: 'Contact', companyId: 'Company', expectedCloseAt: 'Expected close', nextAction: 'Next action',
  nextActionAt: 'Next action date', lostReason: 'Lost reason', contactEmail: 'Contact email', owner: 'Owner',
};
export const EVENT_LABEL = {
  'email.sent': 'Email sent', 'email.clicked': 'Email link clicked', 'email.replied': 'Email reply received',
  'form.submitted': 'Form submitted', 'meeting.booked': 'Meeting booked', 'payment.succeeded': 'Payment received',
};
export const LOST_REASONS = ['Price', 'Timing', 'Went with a competitor', 'No budget', 'No response', 'Not a fit', 'Other'];
/** Web revenue.ts PROJECTS: the brands a product can be mapped to. */
export const REVENUE_PROJECTS = ['InfiniBot Cloud', 'FlyPic', 'Robovoice', 'InfiniBot plugins', 'Infinitrade', 'Courses / digital products', 'KinglyVault', 'Agency clients'];
export const PROVIDER_LABEL = { whop: 'Whop', stripe: 'Stripe', legacy: 'Imported' };

// ── Confirmations: the web's wording, asked before the same calls ──
export const CONFIRM = {
  deleteDeal: () => ({ title: 'Delete this deal?', action: 'Delete deal' }),
  deleteContact: (name) => ({ title: `Delete ${name}? This removes their timeline too.`, action: 'Delete contact' }),
  deleteContacts: (n) => ({ title: `Delete ${n} contacts? Their timeline is deleted too.`, action: `Delete ${n}` }),
  backfill: () => ({ title: 'Re-read the full history from the provider? Nothing is duplicated.', action: 'Re-import history', tone: 'primary' }),
  disconnect: (label) => ({ title: `Disconnect ${label}? Its ledger rows are kept.`, action: 'Disconnect' }),
  deleteBusiness: (name) => ({ title: `Are you sure you want to delete ${name}?`, message: 'This action cannot be undone.', action: 'Delete business' }),
};

// ── Deals ─────────────────────────────────────────────────────────
/** Fields a stage asks for, split into ones we can fill here and ones that need the deal opened. */
export function splitNeeds(needs = []) {
  const blockers = needs.filter((f) => ['contactId', 'companyId', 'contactEmail'].includes(f));
  return { blockers, fields: needs.filter((f) => !blockers.includes(f)) };
}
export function needsPatch(fields, v) {
  const patch = {};
  for (const f of fields) {
    if (f === 'valueCents') {
      const cents = parseMoney(v.valueCents);
      if (!cents) throw new Error('Deal value is required');
      patch.valueCents = cents;
    } else {
      const value = f === 'expectedCloseAt' || f === 'nextActionAt' ? fromDay(v[f]) : String(v[f] || '').trim();
      if (!value) throw new Error(`${FIELD_LABEL[f] || f} is required`);
      patch[f] = value;
    }
  }
  return patch;
}
export function dealParams(v, deal) {
  if (!v.title?.trim()) throw new Error('Title is required');
  const valueCents = parseMoney(v.value);
  if (valueCents === null) throw new Error('Value must be a number');
  return {
    ...(deal?.id ? { id: deal.id } : {}),
    title: v.title.trim(),
    ...(v.stageId && !deal?.id ? { stageId: v.stageId } : {}),
    valueCents,
    nextAction: v.nextAction?.trim() || null,
    nextActionAt: fromDay(v.nextActionAt),
    expectedCloseAt: fromDay(v.expectedCloseAt),
  };
}
/** The contact a new deal saves first, or null when none was typed. */
export function dealContactParams(v) {
  const [name, email, companyName] = [v.contactName, v.contactEmail, v.companyName].map((s) => s?.trim() || undefined);
  return name || email ? { contact: { name, email, companyName } } : null;
}
/** Two ordered writes, exactly like the web's "Save pipeline". */
export function stagesPlan(payload, stages, rules) {
  if (!stages.length) throw new Error('Keep at least one stage');
  if (stages.some((s) => !s.name?.trim())) throw new Error('Every stage needs a name');
  const removed = payload.pipeline.stages.filter((s) => !stages.some((d) => d.id === s.id));
  return {
    removed,
    stages: {
      pipelineId: payload.pipeline.id, stages,
      moveDealsTo: removed.length ? stages.find((d) => d.id && (d.kind || 'open') === 'open')?.id : undefined,
    },
    rules: { pipelineId: payload.pipeline.id, rules: rules.filter((r) => r.toStageId).map(({ id, ...r }) => (id ? { id, ...r } : r)) },
  };
}

// ── Contacts, clients ─────────────────────────────────────────────
const tagList = (s) => String(s || '').split(',').map((t) => t.trim()).filter(Boolean);
export function contactParams(v, contact) {
  if (contact) {
    return {
      id: contact.id,
      contact: {
        name: v.name, email: v.email || null, phone: v.phone || null, title: v.title || null, lifecycle: v.lifecycle,
        city: v.city || null, country: v.country || null, emailOptIn: Boolean(v.optIn), tags: tagList(v.tags),
      },
    };
  }
  if (!v.name?.trim() && !v.email?.trim() && !v.phone?.trim()) throw new Error('Add a name, email or phone');
  return {
    createDeal: Boolean(v.createDeal),
    contact: {
      name: v.name || undefined, email: v.email || undefined, phone: v.phone || undefined, companyName: v.companyName || undefined,
      title: v.title || undefined, lifecycle: v.lifecycle || 'lead', emailOptIn: Boolean(v.optIn), tags: v.tags ? tagList(v.tags) : undefined,
    },
  };
}
export const lifetimeValue = (payments = []) =>
  payments.filter((p) => p.type === 'charge' && p.status !== 'failed').reduce((a, p) => a + p.net_cents, 0);
export const outstanding = (invoices = []) =>
  invoices.filter((i) => i.status !== 'void' && i.status !== 'paid').reduce((a, i) => a + i.balanceCents, 0);
export const openDealValue = (deals = []) => deals.filter((d) => d.status === 'open').reduce((a, d) => a + d.valueCents, 0);

// ── Money ─────────────────────────────────────────────────────────
export const invoiceStatus = (i) =>
  i.status === 'overdue' && i.originalStatus === 'partially_paid' ? 'partially paid · overdue' : String(i.status).replace('_', ' ');
/** Signed the way the web ledger signs it: only charges add money. */
export const ledgerNet = (t) => (t.type === 'charge' ? t.netCents : -Math.abs(t.netCents || t.grossCents));
export const ledgerGross = (t) => (t.type === 'charge' ? t.grossCents : -Math.abs(t.grossCents));
export const initials = (name) => {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
};
