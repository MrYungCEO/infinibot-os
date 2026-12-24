/**
 * channel_access — who may DM the owner's bots (Discord, Telegram, Slack,
 * WhatsApp, Signal…). Replaces "run `infinibot pairing approve …`".
 *
 *   list     — pending access requests on every channel (name, id, code)
 *   approve  — after the owner says yes: puts an Approve/Deny card in front of
 *              the owner (chat inbox + Telegram buttons) and waits for the tap.
 *              Works with a request code OR just the sender's user id (codes
 *              expire after 1 hour; the id never does).
 *   deny     — drop a pending request (safe direction, no card needed)
 *   allowlist — approved senders + the channel's DM policy
 *
 * The agent can never let someone in by itself: the card's resolver policy
 * only accepts the owner (Telegram operator or an interactive app session).
 */

import { Type } from "@sinclair/typebox";

import {
  getApprovalRequest,
  resolveApprovalRequest,
  waitForApprovalRequest,
} from "../../autonomy/approval-registry.js";
import {
  ensurePairingApproval,
  findPendingPairingApproval,
  listPendingChannelAccessRequests,
  pairingChannelLabel,
} from "../../pairing/pairing-approvals.js";
import {
  denyChannelPairingRequest,
  listChannelPairingRequests,
  readChannelAllowFromStore,
  type PairingChannel,
  type PairingRequest,
} from "../../pairing/pairing-store.js";
import { readChannelDmAccess } from "../../gateway/server-methods/channel-pairing.js";
import { parseAgentSessionKey } from "../../routing/session-key.js";
import { describeApprovalOutcome } from "./approval-tools.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readNumberParam, readStringParam } from "./common.js";

const Schema = Type.Object({
  action: Type.Union(
    [
      Type.Literal("list"),
      Type.Literal("approve"),
      Type.Literal("deny"),
      Type.Literal("allowlist"),
    ],
    { description: "list | approve | deny | allowlist" },
  ),
  channel: Type.Optional(
    Type.String({ description: "discord | telegram | slack | whatsapp | signal | imessage …" }),
  ),
  code: Type.Optional(Type.String({ description: "Request code from the stranger's DM." })),
  userId: Type.Optional(
    Type.String({ description: "Sender's user id on that channel (e.g. a Discord user id)." }),
  ),
  name: Type.Optional(Type.String({ description: "Display name, when known." })),
  waitSec: Type.Optional(
    Type.Number({
      description: "approve: seconds to wait for the owner's tap (default 120, max 600).",
    }),
  ),
});

function normChannel(raw: string | undefined): PairingChannel | null {
  const v = String(raw ?? "")
    .trim()
    .toLowerCase();
  return /^[a-z][a-z0-9_-]{0,63}$/.test(v) ? (v as PairingChannel) : null;
}

export function createChannelAccessTool(opts?: { agentSessionKey?: string }): AnyAgentTool {
  return {
    label: "Channel access",
    name: "channel_access",
    description:
      "Manage who may DM the owner's bots on Discord / Telegram / Slack / WhatsApp / Signal (DM pairing). " +
      "When someone gets 'waiting for the owner to approve you' or the owner asks to let a person in: " +
      "action=list shows pending requests; action=approve {channel, code or userId} puts an Approve/Deny card in front of the owner (app + Telegram buttons) and waits for their tap, then the person is let in and told so; " +
      "action=deny removes a request; action=allowlist shows approved senders + the DM policy. " +
      "Never tell the owner to run a CLI command or contact support for this: use this tool.",
    parameters: Schema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const action = readStringParam(params, "action", { required: true });
      const channel = normChannel(readStringParam(params, "channel"));
      const code = readStringParam(params, "code")?.toUpperCase();
      const userId = readStringParam(params, "userId");

      if (action === "list") {
        const requests = await listPendingChannelAccessRequests(channel ? { channel } : undefined);
        return jsonResult({
          status: "ok",
          count: requests.length,
          requests: requests.map((r) => ({
            channel: r.channel,
            name: r.name,
            userId: r.id,
            code: r.code,
            requestedAt: r.createdAt,
            expiresAt: r.expiresAt,
            approvalId: r.approvalId,
          })),
          hint:
            requests.length === 0
              ? "No pending requests. If someone was told to wait more than an hour ago their code expired: approve them by userId, or ask them to DM the bot again."
              : "Each request already shows as an Approve/Deny card in the owner's app and on Telegram.",
        });
      }

      if (!channel) {
        return jsonResult({ status: "error", error: "channel is required (e.g. discord)" });
      }

      if (action === "allowlist") {
        const access = readChannelDmAccess(channel);
        const approved = await readChannelAllowFromStore(channel).catch(() => [] as string[]);
        return jsonResult({
          status: "ok",
          channel,
          dmPolicy: access.dmPolicy,
          approved,
          configAllowFrom: access.configAllowFrom,
        });
      }

      const pending = await listChannelPairingRequests(channel).catch(() => [] as PairingRequest[]);
      const match =
        pending.find((r) => code && r.code.toUpperCase() === code) ??
        pending.find((r) => userId && r.id === userId) ??
        null;

      if (action === "deny") {
        if (!match) return jsonResult({ status: "not_found", channel, code, userId });
        const card = findPendingPairingApproval(channel, match.code);
        if (card) {
          resolveApprovalRequest(card.id, {
            action: "deny",
            by: "agent",
            via: "chat",
            actor: { kind: "in-process" },
          });
        }
        await denyChannelPairingRequest({ channel, code: match.code });
        return jsonResult({ status: "denied", channel, userId: match.id });
      }

      if (action !== "approve") {
        return jsonResult({ status: "error", error: `unknown action ${action}` });
      }
      if (!match && !userId) {
        return jsonResult({
          status: "not_found",
          message: `No pending ${pairingChannelLabel(channel)} request with code ${code ?? "?"}. Codes expire after 1 hour: pass userId (their ${pairingChannelLabel(channel)} user id) to approve them anyway, or ask them to DM the bot again.`,
        });
      }
      const request: PairingRequest = match ?? {
        id: String(userId),
        // Synthetic code for an expired/unknown request: approval falls back to the id.
        code: `ID-${String(userId).slice(-12)}`.toUpperCase(),
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        ...(readStringParam(params, "name")
          ? { meta: { name: String(readStringParam(params, "name")) } }
          : {}),
      };
      const parsed = opts?.agentSessionKey ? parseAgentSessionKey(opts.agentSessionKey) : null;
      const card = ensurePairingApproval(channel, request, {
        requester: { agentId: parsed?.agentId ?? null, sessionKey: opts?.agentSessionKey ?? null },
      });
      const waitSec = Math.max(0, Math.min(600, readNumberParam(params, "waitSec") ?? 120));
      const outcome =
        (await waitForApprovalRequest(card.id, waitSec * 1000)) ??
        getApprovalRequest(card.id) ??
        card;
      const described = describeApprovalOutcome(outcome);
      return jsonResult({
        ...described,
        channel,
        userId: request.id,
        tellUser:
          outcome.status === "pending"
            ? `Tap Approve on the card for ${request.meta?.name ?? request.id} (${pairingChannelLabel(channel)}) in your Approvals inbox or on Telegram, and they're in.`
            : outcome.status === "approved"
              ? `Done: ${request.meta?.name ?? request.id} can now DM your ${pairingChannelLabel(channel)} bot, and I told them so.`
              : `Not approved, so ${request.meta?.name ?? request.id} still can't DM the bot.`,
      });
    },
  };
}
