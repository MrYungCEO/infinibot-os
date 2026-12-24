/**
 * Push for approval requests: every `requested` event from the unified
 * approval registry becomes an in-app notification + Expo push deep-linked to
 * `infinibot://approvals/<id>` (docs/mobile/DEEP-LINKS.md), so a phone tap
 * lands on the Approvals screen with approve/deny.
 *
 * The push carries the "approval" notification category, which the app
 * registers with Approve / Deny / Reply action buttons
 * (mobile/src/approvals/approval-push.js). An action resolves through the
 * same approvals.resolve RPC as every other surface, so the registry stays
 * the single source of truth.
 *
 * When a request is resolved anywhere (Telegram, web, phone, expiry) a
 * data-only "approval.resolved" push goes to every device so a phone that
 * still shows the request clears it, even if the app is in the background.
 *
 * Only live requests notify: restoring persisted records on boot emits no
 * `requested` events, so a gateway restart never re-pushes old approvals.
 */

import {
  describeApprovalOutcome,
  onApprovalEvent,
  type ApprovalEvent,
  type ApprovalRecord,
} from "../autonomy/approval-registry.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import type { EmitNotificationOpts } from "../notifications/emit.js";
import type { ExpoMessage } from "../notifications/expo-push-client.js";
import { buildDeepLink } from "../notifications/links.js";

const log = createSubsystemLogger("approvals.push");

/** Must match APPROVAL_CATEGORY in mobile/src/approvals/approval-push.js. */
export const APPROVAL_PUSH_CATEGORY = "approval";

type Emit = (opts: EmitNotificationOpts) => Promise<unknown>;
/** Sends data-only messages to every registered device. */
type SendResolved = (rec: ApprovalRecord) => Promise<unknown>;

/** The notification for one pending approval (exported for tests). */
export function approvalNotification(rec: ApprovalRecord): EmitNotificationOpts {
  const title = `Approval needed: ${rec.title}`.slice(0, 200);
  const who =
    rec.requester.label ?? (rec.requester.agentId ? `agent ${rec.requester.agentId}` : null);
  const summary = rec.summary || (who ? `Requested by ${who}` : "Tap to approve or deny");
  return {
    category: "agent.input_required",
    severity: rec.risk === "high" || rec.risk === "critical" ? "error" : "warn",
    title,
    body: summary.slice(0, 400),
    source: "approvals",
    sourceId: rec.id,
    deepLink: buildDeepLink({ kind: "approval", id: rec.id }),
    displayTitle: title,
    summary: summary.slice(0, 160),
    expiresAt: rec.expiresAt,
    pushCategoryId: APPROVAL_PUSH_CATEGORY,
    data: {
      type: "approval.requested",
      approvalId: rec.id,
      risk: rec.risk,
      approvalSource: rec.source,
      requester: rec.requester,
      expiresAt: rec.expiresAt,
      options: rec.options,
    },
  };
}

/** Data-only push telling devices a request is settled (exported for tests). */
export function approvalResolvedMessage(rec: ApprovalRecord, to: string): ExpoMessage {
  return {
    to,
    data: {
      type: "approval.resolved",
      approvalId: rec.id,
      status: rec.status,
      decidedBy: rec.decidedBy,
      decidedVia: rec.decidedVia,
      decidedAt: rec.decidedAt,
      reason: rec.reason,
      outcome: describeApprovalOutcome(rec),
    },
    priority: "normal",
    _contentAvailable: true,
    // Pointless after a day; don't wake a phone that was off for a week.
    expiration: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
  };
}

async function defaultSendResolved(rec: ApprovalRecord): Promise<void> {
  const { getPushTokenStore } = await import("../notifications/push-token-store.js");
  const { sendExpoPushMessages } = await import("../notifications/expo-push-client.js");
  const store = getPushTokenStore();
  const tokens = store.listValid();
  if (!tokens.length) return;
  const { invalidTokens } = await sendExpoPushMessages(
    tokens.map((t) => approvalResolvedMessage(rec, t.token)),
  );
  for (const token of invalidTokens) store.markInvalid(token);
}

export async function handleApprovalPushEvent(
  e: ApprovalEvent,
  emit: Emit,
  sendResolved: SendResolved = defaultSendResolved,
): Promise<void> {
  try {
    if (e.type === "requested") {
      if (e.record.status !== "pending") return;
      await emit(approvalNotification(e.record));
      return;
    }
    await sendResolved(e.record);
  } catch (err) {
    log.warn("approval push failed", { id: e.record.id, type: e.type, error: String(err) });
  }
}

let unsubscribe: (() => void) | null = null;

/** Subscribe once (idempotent); returns the unsubscribe function. */
export function installApprovalPush(emit?: Emit, sendResolved?: SendResolved): () => void {
  if (unsubscribe) return unsubscribe;
  const doEmit: Emit =
    emit ?? (async (opts) => (await import("../notifications/emit.js")).emitNotification(opts));
  const off = onApprovalEvent((e) => handleApprovalPushEvent(e, doEmit, sendResolved));
  unsubscribe = () => {
    off();
    unsubscribe = null;
  };
  return unsubscribe;
}
