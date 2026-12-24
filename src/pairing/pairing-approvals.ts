/**
 * Channel DM pairing → unified approval cards.
 *
 * When a stranger DMs a bot whose DM policy is "pairing" (Discord, Slack,
 * Telegram, WhatsApp, Signal…), the channel monitor stores a pending request
 * (src/pairing/pairing-store.ts). This module turns each new request into an
 * approval record in the unified registry, so the owner sees it everywhere at
 * once WITHOUT a CLI:
 *   • the web Approvals inbox (top bar) + the Channels page / chat card
 *   • Telegram, with inline Approve / Deny buttons
 *   • phone push
 * Approving (from any of those, or `approvals.resolve`) adds the sender to the
 * channel's approved list and tells them on the same channel. Agents can never
 * approve on their own: the resolver policy only accepts a person (Telegram
 * operator or an interactive UI session).
 */

import {
  createApprovalRequest,
  listApprovalRequests,
  onApprovalEvent,
  resolveApprovalRequest,
  type ApprovalRecord,
} from "../autonomy/approval-registry.js";
import { getPairingAdapter } from "../channels/plugins/pairing.js";
import { loadConfig, type InfinibotConfig } from "../config/config.js";
import {
  addChannelAllowFromStoreEntry,
  approveChannelPairingCode,
  CHANNEL_PAIRING_TTL_MS,
  denyChannelPairingRequest,
  listChannelsWithPairingStores,
  peekChannelPairingRequests,
  onChannelPairingRequested,
  type PairingChannel,
  type PairingRequest,
} from "./pairing-store.js";

export const PAIRING_APPROVAL_KIND = "channel-pairing";

const CHANNEL_LABELS: Record<string, string> = {
  discord: "Discord",
  telegram: "Telegram",
  slack: "Slack",
  whatsapp: "WhatsApp",
  signal: "Signal",
  imessage: "iMessage",
  googlechat: "Google Chat",
  line: "LINE",
  msteams: "Microsoft Teams",
  matrix: "Matrix",
  bluebubbles: "iMessage (BlueBubbles)",
};

export function pairingChannelLabel(channel: string): string {
  const key = String(channel).trim().toLowerCase();
  return CHANNEL_LABELS[key] ?? (key ? key[0]!.toUpperCase() + key.slice(1) : "Channel");
}

/** Best human name for the requester ("@alice", "Alice Smith", or the id). */
export function pairingRequesterName(req: Pick<PairingRequest, "id" | "meta">): string {
  const meta = req.meta ?? {};
  const name =
    meta.name ||
    meta.displayName ||
    meta.tag ||
    meta.username ||
    [meta.firstName, meta.lastName].filter(Boolean).join(" ") ||
    meta.pushName ||
    "";
  return String(name).trim() || req.id;
}

export type PendingChannelAccessRequest = {
  channel: string;
  channelLabel: string;
  id: string;
  code: string;
  name: string;
  tag?: string;
  avatarUrl?: string;
  createdAt: string;
  lastSeenAt?: string;
  expiresAt: string;
  approvalId: string | null;
  meta?: Record<string, string>;
};

export function findPendingPairingApproval(channel: string, code: string): ApprovalRecord | null {
  const want = String(code).trim().toUpperCase();
  return (
    listApprovalRequests({ status: "pending" }).find(
      (r) =>
        r.sourceRef?.kind === PAIRING_APPROVAL_KIND &&
        r.sourceRef.channel === channel &&
        String(r.sourceRef.code ?? "").toUpperCase() === want,
    ) ?? null
  );
}

/** Codes the agent tool makes up for an expired/unknown request ("ID-<user id>"). */
function isSyntheticCode(code: string): boolean {
  return /^ID-/i.test(code);
}

/** A card for this code that was already approved / denied (any surface). */
export function findDecidedPairingApproval(channel: string, code: string): ApprovalRecord | null {
  const want = String(code).trim().toUpperCase();
  if (isSyntheticCode(want)) return null;
  return (
    listApprovalRequests({ status: "all" }).find(
      (r) =>
        r.status !== "pending" &&
        r.sourceRef?.kind === PAIRING_APPROVAL_KIND &&
        r.sourceRef.channel === channel &&
        String(r.sourceRef.code ?? "").toUpperCase() === want,
    ) ?? null
  );
}

/**
 * Create (or reuse) the approval card for one pending pairing request. A code
 * whose card was already decided is never carded again: right after a
 * decision the store may still list the request for a moment (the grant runs
 * async), and re-carding it sent the owner a duplicate Telegram card.
 */
export function ensurePairingApproval(
  channel: PairingChannel,
  req: PairingRequest,
  opts: { requester?: { agentId?: string | null; sessionKey?: string | null } } = {},
): ApprovalRecord {
  const existing =
    findPendingPairingApproval(String(channel), req.code) ??
    findDecidedPairingApproval(String(channel), req.code);
  if (existing) return existing;
  const label = pairingChannelLabel(String(channel));
  const name = pairingRequesterName(req);
  const created = Date.parse(req.createdAt);
  const remaining = Number.isFinite(created)
    ? created + CHANNEL_PAIRING_TTL_MS - Date.now()
    : CHANNEL_PAIRING_TTL_MS;
  const who = name === req.id ? `${label} user ${req.id}` : `${name} (${label} id ${req.id})`;
  return createApprovalRequest({
    source: "custom",
    requester: {
      agentId: opts.requester?.agentId ?? null,
      sessionKey: opts.requester?.sessionKey ?? null,
      label: `${label} DM access`,
    },
    title: `Let ${name} message your agent on ${label}?`,
    summary: `${who} sent your ${label} bot a DM. Approve to let them talk to your agent; deny to ignore them. They were told they're waiting for you.`,
    details: [
      `Channel: ${label}`,
      `User id: ${req.id}`,
      req.meta?.tag ? `Tag: ${req.meta.tag}` : "",
      `Request code: ${req.code}`,
      `First message: ${req.createdAt}`,
    ]
      .filter(Boolean)
      .join("\n"),
    risk: "medium",
    options: ["approve", "deny"],
    sourceRef: {
      kind: PAIRING_APPROVAL_KIND,
      channel: String(channel),
      code: req.code,
      senderId: req.id,
      name,
      ...(req.meta?.avatarUrl ? { avatarUrl: req.meta.avatarUrl } : {}),
    },
    // Match the code's own lifetime (expiry = deny, never approve).
    timeoutMs: Math.max(60_000, remaining),
    resumable: true,
    resolverPolicy: { approveVia: ["telegram", "ui"] },
  });
}

/** Every pending request on every channel, each linked to its approval card. */
export async function listPendingChannelAccessRequests(params?: {
  channel?: string;
  ensureCards?: boolean;
}): Promise<PendingChannelAccessRequest[]> {
  const channels = params?.channel
    ? [String(params.channel).trim().toLowerCase()]
    : listChannelsWithPairingStores();
  const out: PendingChannelAccessRequest[] = [];
  for (const channel of channels) {
    let reqs: PairingRequest[] = [];
    try {
      // Lock-free read: several UI cards poll this at once.
      reqs = await peekChannelPairingRequests(channel as PairingChannel);
    } catch {
      continue;
    }
    // Close cards whose request is gone (approved via CLI, denied, expired).
    const live = new Set(reqs.map((r) => r.code.toUpperCase()));
    for (const card of listApprovalRequests({ status: "pending" })) {
      const ref = card.sourceRef;
      if (ref?.kind !== PAIRING_APPROVAL_KIND || ref.channel !== channel) continue;
      const code = String(ref.code ?? "").toUpperCase();
      if (!code || isSyntheticCode(code) || live.has(code)) continue;
      try {
        resolveApprovalRequest(card.id, {
          action: "deny",
          via: "system",
          by: "system",
          reason: "request no longer pending",
          actor: { kind: "system" },
        });
      } catch {
        // best effort
      }
    }
    for (const req of reqs) {
      // Decided a moment ago, the grant/deny is still being applied: hide it.
      if (findDecidedPairingApproval(channel, req.code)) continue;
      let approval = findPendingPairingApproval(channel, req.code);
      if (!approval && params?.ensureCards !== false) {
        try {
          approval = ensurePairingApproval(channel as PairingChannel, req);
        } catch {
          approval = null;
        }
      }
      const created = Date.parse(req.createdAt);
      out.push({
        channel,
        channelLabel: pairingChannelLabel(channel),
        id: req.id,
        code: req.code,
        name: pairingRequesterName(req),
        ...(req.meta?.tag ? { tag: req.meta.tag } : {}),
        ...(req.meta?.avatarUrl ? { avatarUrl: req.meta.avatarUrl } : {}),
        createdAt: req.createdAt,
        lastSeenAt: req.lastSeenAt,
        expiresAt: new Date(
          (Number.isFinite(created) ? created : Date.now()) + CHANNEL_PAIRING_TTL_MS,
        ).toISOString(),
        approvalId: approval?.id ?? null,
        ...(req.meta ? { meta: req.meta } : {}),
      });
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Let a sender in: consume the pending code (or, if it already expired, add the
 * owner-approved sender id directly) and tell them on their channel.
 */
export async function grantChannelAccess(params: {
  channel: PairingChannel;
  code?: string;
  senderId?: string;
  cfg?: InfinibotConfig;
  notify?: boolean;
}): Promise<{ ok: boolean; id: string | null; notified: boolean; error?: string }> {
  let id: string | null = null;
  if (params.code) {
    const approved = await approveChannelPairingCode({
      channel: params.channel,
      code: params.code,
    });
    id = approved?.id ?? null;
  }
  if (!id && params.senderId) {
    await addChannelAllowFromStoreEntry({ channel: params.channel, entry: params.senderId });
    // Drop any stale pending entry for the same sender.
    await denyChannelPairingRequest({ channel: params.channel, id: params.senderId }).catch(
      () => null,
    );
    id = params.senderId;
  }
  if (!id) return { ok: false, id: null, notified: false, error: "request not found or expired" };
  let notified = false;
  if (params.notify !== false) {
    try {
      const adapter = getPairingAdapter(params.channel);
      if (adapter?.notifyApproval) {
        await adapter.notifyApproval({ cfg: params.cfg ?? loadConfig(), id });
        notified = true;
      }
    } catch {
      notified = false;
    }
  }
  return { ok: true, id, notified };
}

export type PairingApprovalsDeps = {
  log?: { info: (m: string) => void; warn: (m: string) => void };
  broadcast?: (event: string, payload: unknown) => void;
};

let installed: (() => void) | null = null;

/** Wire new pairing requests → approval cards, and decisions → access. */
export function installChannelPairingApprovals(deps: PairingApprovalsDeps = {}): () => void {
  if (installed) return installed;
  const offRequested = onChannelPairingRequested(({ channel, request }) => {
    try {
      const rec = ensurePairingApproval(channel, request);
      deps.log?.info(
        `pairing: ${channel} request from ${request.id} → approval ${rec.id} (Telegram + inbox)`,
      );
      deps.broadcast?.("channel.pairing.changed", { channel, kind: "requested" });
    } catch (err) {
      deps.log?.warn(`pairing: failed to create approval for ${channel}: ${String(err)}`);
    }
  });
  const offResolved = onApprovalEvent(async (event) => {
    if (event.type !== "resolved") return;
    const rec = event.record;
    if (rec.sourceRef?.kind !== PAIRING_APPROVAL_KIND) return;
    const channel = String(rec.sourceRef.channel ?? "") as PairingChannel;
    const code = String(rec.sourceRef.code ?? "");
    const senderId = String(rec.sourceRef.senderId ?? "");
    if (!channel) return;
    try {
      if (rec.status === "approved") {
        const res = await grantChannelAccess({ channel, code, senderId });
        deps.log?.info(
          `pairing: approved ${channel} sender ${res.id ?? senderId} via ${rec.decidedVia ?? "?"} (notified=${res.notified})`,
        );
      } else if (
        rec.status === "denied" &&
        rec.reason !== "expired" &&
        rec.reason !== "request no longer pending"
      ) {
        await denyChannelPairingRequest({ channel, code, id: senderId });
        deps.log?.info(`pairing: denied ${channel} sender ${senderId}`);
      }
    } catch (err) {
      deps.log?.warn(`pairing: failed to apply ${rec.status} for ${channel}: ${String(err)}`);
    }
    deps.broadcast?.("channel.pairing.changed", { channel, kind: rec.status });
  });
  installed = () => {
    offRequested();
    offResolved();
    installed = null;
  };
  return installed;
}
