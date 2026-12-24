/**
 * Approval push on the phone:
 *   • registers the "approval" notification category — Approve / Deny /
 *     Reply (text input → redirect) buttons on every approval push
 *     (server: src/approvals/push-approvals.ts, APPROVAL_PUSH_CATEGORY);
 *   • turns a button press into approvals.resolve, or queues it when the
 *     gateway isn't connected yet (sent on connect, see approval-queue.js);
 *   • clears a stale approval push from the tray once the request is settled
 *     anywhere (WS approval.resolved, or the data-only approval.resolved push).
 * The tap itself still deep-links to infinibot://approvals/<id>, so the
 * Approvals screen opens on that request and shows how it ended.
 */
import { useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { queueDecision, flushQueue } from './approval-queue';
import { resolveOutcome } from './approvals-model';

export const APPROVAL_CATEGORY = 'approval';
export const ACTION_APPROVE = 'approval.approve';
export const ACTION_DENY = 'approval.deny';
export const ACTION_REPLY = 'approval.reply';

/** Who the phone says decided (shown on Telegram / web as "by <name> via InfiniBot app"). */
export function deciderName() {
  try {
    // eslint-disable-next-line global-require
    const Device = require('expo-device');
    const name = Device?.deviceName || Device?.modelName;
    if (name) return String(name).slice(0, 60);
  } catch { /* not available (web / tests) */ }
  return 'Phone';
}

export async function registerApprovalCategory(N = Notifications) {
  if (typeof N?.setNotificationCategoryAsync !== 'function') return false;
  try {
    await N.setNotificationCategoryAsync(APPROVAL_CATEGORY, [
      { identifier: ACTION_APPROVE, buttonTitle: 'Approve', options: { opensAppToForeground: true } },
      { identifier: ACTION_DENY, buttonTitle: 'Deny', options: { isDestructive: true, opensAppToForeground: true } },
      {
        identifier: ACTION_REPLY,
        buttonTitle: 'Reply',
        textInput: { submitButtonTitle: 'Redirect', placeholder: 'New instructions for the agent' },
        options: { opensAppToForeground: true },
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

/** response → {id, action, note} for an approval button press, else null. */
export function decisionFromResponse(response) {
  const content = response?.notification?.request?.content;
  const data = content?.data || {};
  const id = typeof data.approvalId === 'string' ? data.approvalId : null;
  if (!id) return null;
  switch (response?.actionIdentifier) {
    case ACTION_APPROVE: return { id, action: 'approve' };
    case ACTION_DENY: return { id, action: 'deny' };
    case ACTION_REPLY: {
      const note = String(response?.userText || '').trim();
      // An empty reply is not a decision; the tap still opens the screen.
      return note ? { id, action: 'redirect', note } : null;
    }
    default: return null; // plain tap → deep link only
  }
}

/** Remove every presented notification that belongs to this approval. */
export async function dismissApprovalNotifications(approvalId, N = Notifications) {
  if (!approvalId || typeof N?.getPresentedNotificationsAsync !== 'function') return 0;
  try {
    const shown = await N.getPresentedNotificationsAsync();
    let n = 0;
    for (const item of shown || []) {
      if (item?.request?.content?.data?.approvalId === approvalId) {
        await N.dismissNotificationAsync(item.request.identifier);
        n++;
      }
    }
    return n;
  } catch {
    return 0;
  }
}

/**
 * Send (or queue) one decision. Returns the user-facing outcome
 * ({kind, text}); `queued: true` when it waits for a connection.
 */
export async function submitDecision(d, { sendReq, connected }) {
  const params = { id: d.id, action: d.action, note: d.note || undefined, by: deciderName(), via: 'mobile' };
  if (!connected || typeof sendReq !== 'function') {
    await queueDecision(d);
    return { kind: 'queued', text: 'Saved — it will be sent when the app reconnects.', queued: true };
  }
  try {
    const res = await sendReq('approvals.resolve', params);
    const outcome = resolveOutcome(res, d.action);
    if (outcome.kind !== 'error') void dismissApprovalNotifications(d.id);
    return outcome;
  } catch (e) {
    await queueDecision(d);
    return { kind: 'queued', text: `Not sent (${e?.message || 'offline'}) — will retry on reconnect.`, queued: true };
  }
}

const HANDLED_KEY = 'infinibot.approvals.handledResponses.v1';

/**
 * True the first time a given button press is seen, false after. The OS keeps
 * returning the last response from getLastNotificationResponseAsync on every
 * launch; without this an old Approve press would replay on each cold start.
 */
export async function claimResponse(response) {
  const reqId = response?.notification?.request?.identifier || '';
  const key = `${reqId}|${response?.actionIdentifier || ''}|${response?.userText || ''}`;
  try {
    const raw = await AsyncStorage.getItem(HANDLED_KEY);
    const seen = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(seen) ? seen : [];
    if (list.includes(key)) return false;
    await AsyncStorage.setItem(HANDLED_KEY, JSON.stringify([...list, key].slice(-50)));
  } catch { /* storage trouble: the server is idempotent anyway */ }
  return true;
}

/**
 * App-level wiring (mounted once in App.js). `onOutcome(id, outcome)` lets the
 * shell show a banner for decisions made from a push button.
 */
export function useApprovalPush(gateway, onOutcome) {
  const connected = gateway?.status === 'connected';
  const ref = useRef({ sendReq: gateway?.sendReq, connected, onOutcome });
  ref.current = { sendReq: gateway?.sendReq, connected, onOutcome };

  useEffect(() => { void registerApprovalCategory(); }, []);

  // Push action buttons.
  useEffect(() => {
    if (typeof Notifications.addNotificationResponseReceivedListener !== 'function') return undefined;
    const handle = async (response) => {
      const d = decisionFromResponse(response);
      if (!d || !(await claimResponse(response))) return;
      const out = await submitDecision(d, ref.current);
      ref.current.onOutcome?.(d.id, out);
    };
    const sub = Notifications.addNotificationResponseReceivedListener((r) => { void handle(r); });
    // Cold start from a button press: the listener wasn't attached yet.
    Notifications.getLastNotificationResponseAsync?.()
      .then((r) => { if (r && decisionFromResponse(r)) void handle(r); })
      .catch(() => {});
    return () => sub?.remove?.();
  }, []);

  // Data-only "approval.resolved" push (another surface decided) → clear tray.
  useEffect(() => {
    if (typeof Notifications.addNotificationReceivedListener !== 'function') return undefined;
    const sub = Notifications.addNotificationReceivedListener((n) => {
      const data = n?.request?.content?.data;
      if (data?.type === 'approval.resolved' && data.approvalId) void dismissApprovalNotifications(data.approvalId);
    });
    return () => sub?.remove?.();
  }, []);

  // WS approval.resolved while connected → clear tray too.
  useEffect(() => {
    if (typeof gateway?.subscribeEvent !== 'function') return undefined;
    return gateway.subscribeEvent('approval.resolved', (p) => {
      const id = p?.record?.id;
      if (id) void dismissApprovalNotifications(id);
    });
  }, [gateway?.subscribeEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reconnect → send decisions queued while offline.
  useEffect(() => {
    if (!connected || typeof gateway?.sendReq !== 'function') return;
    const send = (d) => gateway.sendReq('approvals.resolve', {
      id: d.id, action: d.action, note: d.note || undefined, by: deciderName(), via: 'mobile',
    });
    void flushQueue(send).then((results) => {
      for (const r of results) {
        if (r.outcome.kind !== 'error') void dismissApprovalNotifications(r.id);
        ref.current.onOutcome?.(r.id, r.outcome);
      }
    });
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
}
