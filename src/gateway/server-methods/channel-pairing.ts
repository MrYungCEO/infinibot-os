/**
 * Channel DM access RPCs — approve strangers who DM your bots without a CLI.
 *
 *   channels.pairing.list     {channel?}            — pending requests (every channel), each
 *                                                    linked to its approval card (approvalId)
 *   channels.pairing.approve  {channel, code}        — interactive UI: approve now (closes the
 *                                                    card everywhere). Anyone else: returns
 *                                                    {status:"approval_required", approvalId}
 *   channels.pairing.deny     {channel, code}
 *   channels.allowlist.get    {channel, accountId?} — approved senders (store + config) + DM policy
 *   channels.allowlist.add    {channel, entry}      — interactive UI only
 *   channels.allowlist.remove {channel, entry}      — interactive UI only
 *
 * Works for every channel with a pairing store (Discord, Slack, Telegram,
 * WhatsApp, Signal…) whether or not its plugin is loaded in this process: the
 * stores are plain files under <stateDir>/credentials.
 */

import { resolveApprovalRequest, type ApprovalActor } from "../../autonomy/approval-registry.js";
import { loadConfig } from "../../config/config.js";
import {
  ensurePairingApproval,
  findPendingPairingApproval,
  grantChannelAccess,
  listPendingChannelAccessRequests,
  pairingChannelLabel,
} from "../../pairing/pairing-approvals.js";
import {
  denyChannelPairingRequest,
  listChannelPairingRequests,
  readChannelAllowFromStore,
  removeChannelAllowFromStoreEntry,
  type PairingChannel,
} from "../../pairing/pairing-store.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import { approvalViaFromClient } from "./exec-approval.js";
import type { GatewayRequestHandlers } from "./types.js";

export const CHANNEL_PAIRING_READ_METHODS = [
  "channels.pairing.list",
  "channels.allowlist.get",
] as const;
/** Deciding who may talk to the agent = operator.approvals (agents can't). */
export const CHANNEL_PAIRING_RESOLVE_METHODS = [
  "channels.pairing.approve",
  "channels.pairing.deny",
  "channels.allowlist.add",
  "channels.allowlist.remove",
] as const;

const INTERACTIVE_MODES = new Set(["ui", "webchat"]);
const DM_POLICIES = new Set(["pairing", "allowlist", "open", "disabled"]);

function channelParam(raw: unknown): PairingChannel | null {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return /^[a-z][a-z0-9_-]{0,63}$/.test(v) ? (v as PairingChannel) : null;
}

function str(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

type Client = Parameters<GatewayRequestHandlers[string]>[0]["client"];

function actorFrom(client: Client): ApprovalActor {
  return {
    kind: "rpc",
    clientMode: client?.connect?.client?.mode,
    authMethod: client?.authMethod,
    saasTenantId: client?.saasTenantId,
    saasRole: client?.saasRole,
  };
}

function isInteractive(client: Client): boolean {
  // No connect frame = in-process call (tests / internal) — trusted.
  if (!client?.connect) return true;
  return INTERACTIVE_MODES.has(String(client.connect.client?.mode ?? ""));
}

/** DM policy + config allowFrom for a channel account, read from config. */
export function readChannelDmAccess(
  channel: string,
  accountId?: string,
): { dmPolicy: string; configAllowFrom: string[]; policyPath: string; allowFromPath: string } {
  const cfg = loadConfig() as unknown as {
    channels?: Record<string, Record<string, unknown> | undefined>;
  };
  const section = (cfg.channels?.[channel] ?? {}) as Record<string, unknown>;
  const accounts = (section.accounts ?? {}) as Record<string, Record<string, unknown>>;
  const account = accountId && accounts[accountId] ? accounts[accountId] : undefined;
  const base = account ?? section;
  const prefix = account ? `channels.${channel}.accounts.${accountId}` : `channels.${channel}`;
  // Discord/Slack keep DM settings under `dm`; Telegram/WhatsApp/Signal at the top.
  const dm = (base.dm ?? section.dm) as Record<string, unknown> | undefined;
  const nested = dm && (dm.policy !== undefined || dm.allowFrom !== undefined);
  const policyRaw = nested ? dm?.policy : (base.dmPolicy ?? section.dmPolicy);
  const allowRaw = nested ? dm?.allowFrom : (base.allowFrom ?? section.allowFrom);
  const dmPolicy =
    typeof policyRaw === "string" && DM_POLICIES.has(policyRaw) ? policyRaw : "pairing";
  return {
    dmPolicy,
    configAllowFrom: Array.isArray(allowRaw) ? allowRaw.map((x) => String(x)) : [],
    policyPath:
      nested || channel === "discord" || channel === "slack"
        ? `${prefix}.dm.policy`
        : `${prefix}.dmPolicy`,
    allowFromPath:
      nested || channel === "discord" || channel === "slack"
        ? `${prefix}.dm.allowFrom`
        : `${prefix}.allowFrom`,
  };
}

export const channelPairingHandlers: GatewayRequestHandlers = {
  "channels.pairing.list": async ({ params, respond }) => {
    const channel = params?.channel !== undefined ? channelParam(params.channel) : undefined;
    if (params?.channel !== undefined && !channel) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "invalid channel"));
      return;
    }
    try {
      const requests = await listPendingChannelAccessRequests({
        ...(channel ? { channel } : {}),
      });
      respond(true, { ok: true, requests, count: requests.length });
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, String(err)));
    }
  },

  "channels.pairing.approve": async ({ params, respond, client }) => {
    const channel = channelParam(params?.channel);
    const code = str(params?.code)?.toUpperCase();
    if (!channel || !code) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "channel and code required"),
      );
      return;
    }
    const pending = (await listChannelPairingRequests(channel)).find(
      (r) => r.code.toUpperCase() === code,
    );
    if (!pending) {
      respond(true, {
        ok: false,
        error: "not_found",
        message: `No pending ${pairingChannelLabel(channel)} request with code ${code} (codes expire after 1 hour; ask them to DM the bot again).`,
      });
      return;
    }
    const card = ensurePairingApproval(channel, pending);
    if (!isInteractive(client)) {
      respond(true, {
        ok: false,
        status: "approval_required",
        approvalId: card.id,
        tellUser: `Approve ${pending.meta?.name ?? pending.id} in the Approvals inbox or on Telegram.`,
      });
      return;
    }
    // Resolve the card: the registry listener grants access + notifies the
    // sender, and every surface (Telegram, inbox, phone) updates at once.
    const res = resolveApprovalRequest(card.id, {
      action: "approve",
      by: client?.connect?.client?.displayName ?? client?.connect?.client?.id ?? "operator",
      via: approvalViaFromClient(client),
      actor: client?.connect ? actorFrom(client) : { kind: "rpc", clientMode: "ui" },
    });
    if (!res.ok) {
      respond(true, { ok: false, error: res.error, message: res.message });
      return;
    }
    respond(true, { ok: true, channel, id: pending.id, approvalId: card.id });
  },

  "channels.pairing.deny": async ({ params, respond, client }) => {
    const channel = channelParam(params?.channel);
    const code = str(params?.code)?.toUpperCase();
    if (!channel || !code) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "channel and code required"),
      );
      return;
    }
    const card = findPendingPairingApproval(channel, code);
    if (card) {
      resolveApprovalRequest(card.id, {
        action: "deny",
        by: client?.connect?.client?.displayName ?? "operator",
        via: approvalViaFromClient(client),
        actor: client?.connect ? actorFrom(client) : undefined,
      });
    }
    const removed = await denyChannelPairingRequest({ channel, code });
    respond(true, { ok: true, removed: Boolean(removed) });
  },

  "channels.allowlist.get": async ({ params, respond }) => {
    const channel = channelParam(params?.channel);
    if (!channel) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "channel required"));
      return;
    }
    const access = readChannelDmAccess(channel, str(params?.accountId));
    const approved = await readChannelAllowFromStore(channel).catch(() => [] as string[]);
    respond(true, {
      ok: true,
      channel,
      dmPolicy: access.dmPolicy,
      policyPath: access.policyPath,
      allowFromPath: access.allowFromPath,
      configAllowFrom: access.configAllowFrom,
      approved,
    });
  },

  "channels.allowlist.add": async ({ params, respond, client }) => {
    const channel = channelParam(params?.channel);
    const entry = str(params?.entry);
    if (!channel || !entry) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "channel and entry required"),
      );
      return;
    }
    if (!isInteractive(client)) {
      respond(true, {
        ok: false,
        error: "not_authorized",
        message:
          "Only the owner (from the app) can add people directly; agents use channel_access.",
      });
      return;
    }
    const res = await grantChannelAccess({ channel, senderId: entry, notify: false });
    const approved = await readChannelAllowFromStore(channel).catch(() => [] as string[]);
    respond(true, { ok: res.ok, approved });
  },

  "channels.allowlist.remove": async ({ params, respond, client }) => {
    const channel = channelParam(params?.channel);
    const entry = str(params?.entry);
    if (!channel || !entry) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "channel and entry required"),
      );
      return;
    }
    if (!isInteractive(client)) {
      respond(true, { ok: false, error: "not_authorized" });
      return;
    }
    const res = await removeChannelAllowFromStoreEntry({ channel, entry });
    respond(true, { ok: true, changed: res.changed, approved: res.allowFrom });
  },
};
