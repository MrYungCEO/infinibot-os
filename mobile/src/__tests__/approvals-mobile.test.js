/**
 * Phone approvals inbox: model merge/order/outcome text, resolve outcomes,
 * push action buttons → approvals.resolve, offline queue + reconnect flush,
 * and clearing settled approvals from the tray.
 */
jest.mock('expo-device', () => ({ deviceName: 'Ash iPhone' }), { virtual: true });

const Notifications = require('expo-notifications');
const AsyncStorage = require('@react-native-async-storage/async-storage');
const {
  mergeRecords, sortedLists, outcomeText, countdownText, actionsFor, resolveOutcome, enqueueDecision, pruneQueue,
} = require('../approvals/approvals-model');
const { flushQueue, readQueue, queueDecision } = require('../approvals/approval-queue');
const {
  APPROVAL_CATEGORY, ACTION_APPROVE, ACTION_DENY, ACTION_REPLY,
  registerApprovalCategory, decisionFromResponse, claimResponse, dismissApprovalNotifications, submitDecision,
} = require('../approvals/approval-push');

const rec = (over = {}) => ({
  id: 'apr_1', title: 'Deploy', summary: 's', details: 'git push', risk: 'high',
  options: ['approve', 'deny'], status: 'pending', createdAt: 1000, expiresAt: 10_000_000, ...over,
});
const resp = (actionIdentifier, data = { approvalId: 'apr_1' }, userText) => ({
  actionIdentifier, userText, notification: { request: { identifier: 'n1', content: { data } } },
});

beforeEach(() => { AsyncStorage._reset(); });

describe('approvals model', () => {
  test('a resolved record is never overwritten by a stale pending one', () => {
    let m = mergeRecords({}, [rec()]);
    m = mergeRecords(m, [rec({ status: 'approved', decidedAt: 5, decidedBy: '@boss', decidedVia: 'telegram' })]);
    m = mergeRecords(m, [rec()]); // late list response
    expect(m.apr_1.status).toBe('approved');
  });

  test('pending sorted by soonest expiry; past-due pending moves to history', () => {
    const m = mergeRecords({}, [
      rec({ id: 'a', expiresAt: 3000 }), rec({ id: 'b', expiresAt: 2000 }), rec({ id: 'c', expiresAt: 500 }),
    ]);
    const { pending, done } = sortedLists(m, 1000);
    expect(pending.map((r) => r.id)).toEqual(['b', 'a']);
    expect(done.map((r) => r.id)).toEqual(['c']);
  });

  test('outcome text names who, where and when', () => {
    const at = new Date(2026, 10, 4, 17, 52).getTime();
    expect(outcomeText(rec({ status: 'approved', decidedBy: '@boss', decidedVia: 'telegram', decidedAt: at })))
      .toBe('Approved by @boss via Telegram at 17:52');
    expect(outcomeText(rec({ status: 'denied', decidedVia: 'system', reason: 'expired', decidedAt: at })))
      .toBe('Expired at 17:52 — denied automatically');
    expect(outcomeText(rec({ status: 'redirected', decidedBy: 'Ash iPhone', decidedVia: 'mobile', decidedAt: at })))
      .toBe('Redirected by Ash iPhone via the InfiniBot app at 17:52');
  });

  test('countdown + buttons', () => {
    expect(countdownText(5 * 60000, 0)).toBe('expires in 5m');
    expect(countdownText(65 * 60000, 0)).toBe('expires in 1h 05m');
    expect(countdownText(0, 1)).toBe('expired');
    expect(actionsFor(rec({ options: ['approve', 'deny', 'redirect'] }))).toEqual(['approve', 'deny', 'redirect']);
    expect(actionsFor(rec({ status: 'approved' }))).toEqual([]);
  });

  test('resolve outcomes keep the server message', () => {
    expect(resolveOutcome({ ok: true }, 'approve')).toEqual({ kind: 'ok', text: 'Approved' });
    expect(resolveOutcome({ ok: true, duplicate: true }, 'deny').text).toBe('Denied (already recorded)');
    expect(resolveOutcome({ ok: false, error: 'already_resolved', message: 'Already approved by @boss via Telegram at 17:52 UTC.' }))
      .toEqual({ kind: 'lost', text: 'Already approved by @boss via Telegram at 17:52 UTC.' });
    expect(resolveOutcome({ ok: false, error: 'expired', message: 'This request expired…' }).kind).toBe('expired');
    expect(resolveOutcome({ ok: false, error: 'note_required' }).kind).toBe('invalid');
  });

  test('queue keeps one decision per approval and prunes old ones', () => {
    let q = enqueueDecision([], { id: 'a', action: 'approve' }, 1);
    q = enqueueDecision(q, { id: 'a', action: 'deny' }, 2);
    q = enqueueDecision(q, { id: 'b', action: 'nope' }, 3);
    expect(q).toEqual([{ id: 'a', action: 'deny', note: undefined, at: 2, tries: 0 }]);
    expect(pruneQueue(q, 8 * 24 * 3600 * 1000)).toEqual([]);
  });
});

describe('push action buttons', () => {
  test('registers the approval category with Approve / Deny / Reply', async () => {
    const N = { setNotificationCategoryAsync: jest.fn(async () => {}) };
    expect(await registerApprovalCategory(N)).toBe(true);
    const [cat, actions] = N.setNotificationCategoryAsync.mock.calls[0];
    expect(cat).toBe(APPROVAL_CATEGORY);
    expect(actions.map((a) => a.identifier)).toEqual([ACTION_APPROVE, ACTION_DENY, ACTION_REPLY]);
    expect(actions[2].textInput).toBeTruthy();
  });

  test('button presses map to decisions; plain taps and empty replies do not', () => {
    expect(decisionFromResponse(resp(ACTION_APPROVE))).toEqual({ id: 'apr_1', action: 'approve' });
    expect(decisionFromResponse(resp(ACTION_DENY))).toEqual({ id: 'apr_1', action: 'deny' });
    expect(decisionFromResponse(resp(ACTION_REPLY, undefined, ' use staging '))).toEqual({ id: 'apr_1', action: 'redirect', note: 'use staging' });
    expect(decisionFromResponse(resp(ACTION_REPLY, undefined, '  '))).toBeNull();
    expect(decisionFromResponse(resp('expo.modules.notifications.actions.DEFAULT'))).toBeNull();
    expect(decisionFromResponse(resp(ACTION_APPROVE, { other: 1 }))).toBeNull();
  });

  test('connected: resolves via approvals.resolve as the phone, and clears the tray', async () => {
    Notifications.getPresentedNotificationsAsync.mockImplementation(async () => [
      { request: { identifier: 'x1', content: { data: { approvalId: 'apr_1' } } } },
      { request: { identifier: 'x2', content: { data: { approvalId: 'other' } } } },
    ]);
    Notifications.dismissNotificationAsync.mockClear();
    const sendReq = jest.fn(async () => ({ ok: true }));
    const out = await submitDecision({ id: 'apr_1', action: 'approve' }, { sendReq, connected: true });
    expect(out.kind).toBe('ok');
    expect(sendReq).toHaveBeenCalledWith('approvals.resolve', expect.objectContaining({
      id: 'apr_1', action: 'approve', via: 'mobile', by: 'Ash iPhone',
    }));
    await new Promise((r) => setImmediate(r));
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith('x1');
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(await readQueue()).toEqual([]);
  });

  test('lost race: the other surface is named and nothing is queued', async () => {
    const sendReq = jest.fn(async () => ({ ok: false, error: 'already_resolved', message: 'Already denied by @boss via Telegram at 17:52 UTC.' }));
    const out = await submitDecision({ id: 'apr_1', action: 'approve' }, { sendReq, connected: true });
    expect(out).toEqual({ kind: 'lost', text: 'Already denied by @boss via Telegram at 17:52 UTC.' });
    expect(await readQueue()).toEqual([]);
  });

  test('offline: queued, then flushed on reconnect; expired answers are reported, not retried', async () => {
    const out = await submitDecision({ id: 'apr_1', action: 'approve' }, { sendReq: null, connected: false });
    expect(out.kind).toBe('queued');
    await queueDecision({ id: 'apr_2', action: 'deny' });
    await queueDecision({ id: 'apr_3', action: 'deny' });
    expect((await readQueue()).map((q) => q.id)).toEqual(['apr_1', 'apr_2', 'apr_3']);
    const resolve = jest.fn(async (d) => {
      if (d.id === 'apr_1') return { ok: true };
      if (d.id === 'apr_2') return { ok: false, error: 'expired', message: 'This request expired at 18:00 UTC and was denied automatically, so your decision was not applied.' };
      throw new Error('socket closed');
    });
    const results = await flushQueue(resolve);
    expect(results.map((r) => [r.id, r.outcome.kind])).toEqual([['apr_1', 'ok'], ['apr_2', 'expired']]);
    const left = await readQueue();
    expect(left).toEqual([expect.objectContaining({ id: 'apr_3', tries: 1 })]);
  });

  test('a send that throws mid-flight is queued for retry', async () => {
    const sendReq = jest.fn(async () => { throw new Error('timeout'); });
    const out = await submitDecision({ id: 'apr_9', action: 'deny' }, { sendReq, connected: true });
    expect(out.queued).toBe(true);
    expect((await readQueue()).map((q) => q.id)).toEqual(['apr_9']);
  });

  test('a button press is acted on once, even when the OS replays it on every launch', async () => {
    const r = resp(ACTION_APPROVE);
    expect(await claimResponse(r)).toBe(true);
    expect(await claimResponse(r)).toBe(false);
    expect(await claimResponse(resp(ACTION_DENY))).toBe(true);
  });

  test('dismiss is a no-op without the native API', async () => {
    expect(await dismissApprovalNotifications('apr_1', {})).toBe(0);
  });
});

describe('global approval sheet vs the inbox', () => {
  const { activePrompt } = require('../user-input/user-input-model');
  const base = {
    pending: [{ id: 'q1', kind: 'question', status: 'pending', createdAt: 2 }],
    approvals: [{ id: 'a1', createdAt: 1, status: 'pending', options: ['approve', 'deny'] }],
    focusId: null, dismissed: [],
  };
  test('the sheet pops an approval normally, but not while the inbox is open', () => {
    expect(activePrompt(base).id).toBe('a1');
    expect(activePrompt({ ...base, approvalsInboxOpen: true }).id).toBe('q1');
    expect(activePrompt({ ...base, pending: [], approvalsInboxOpen: true })).toBeNull();
  });
});
