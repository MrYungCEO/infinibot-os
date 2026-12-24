import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notifyApproval = vi.fn(async () => {});
vi.mock("../channels/plugins/pairing.js", () => ({
  // Discord is an extension channel: its adapter comes from the plugin registry.
  getPairingAdapter: (channel: string) =>
    channel === "discord"
      ? {
          idLabel: "discordUserId",
          normalizeAllowEntry: (e: string) => e.replace(/^(discord|user):/i, ""),
          notifyApproval,
        }
      : null,
}));

import {
  _resetApprovalRegistry,
  listApprovalRequests,
  resolveApprovalRequest,
} from "../autonomy/approval-registry.js";
import { channelPairingHandlers } from "../gateway/server-methods/channel-pairing.js";
import { buildPairingReply } from "./pairing-messages.js";
import {
  installChannelPairingApprovals,
  listPendingChannelAccessRequests,
  PAIRING_APPROVAL_KIND,
} from "./pairing-approvals.js";
import {
  listChannelPairingRequests,
  readChannelAllowFromStore,
  upsertChannelPairingRequest,
} from "./pairing-store.js";

const DISCORD_USER = "110000000000000003";

let stateDir: string;
let approvalsDir: string;
let prevState: string | undefined;
let uninstall: (() => void) | null = null;

async function flush() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

beforeEach(() => {
  prevState = process.env.INFINIBOT_STATE_DIR;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-pairing-approvals-"));
  approvalsDir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-pairing-approvals-reg-"));
  process.env.INFINIBOT_STATE_DIR = stateDir;
  _resetApprovalRegistry({ dir: approvalsDir });
  notifyApproval.mockClear();
  uninstall = installChannelPairingApprovals();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  _resetApprovalRegistry();
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(approvalsDir, { recursive: true, force: true });
});

async function strangerDms() {
  return await upsertChannelPairingRequest({
    channel: "discord",
    id: DISCORD_USER,
    meta: {
      name: "sampleuser",
      tag: "sampleuser#0",
      avatarUrl: "https://cdn.discordapp.com/a.png",
    },
  });
}

function webchatClient() {
  return {
    connect: {
      role: "operator",
      scopes: ["operator.admin"],
      client: { id: "ui", mode: "webchat" },
    },
  } as never;
}

function backendClient() {
  return {
    connect: {
      role: "operator",
      scopes: ["operator.admin"],
      client: { id: "agent", mode: "backend" },
    },
  } as never;
}

async function call(method: string, params: Record<string, unknown>, client: unknown) {
  let out: { ok: boolean; payload: unknown; error: unknown } | null = null;
  await channelPairingHandlers[method]!({
    params,
    client,
    respond: (ok: boolean, payload: unknown, error: unknown) => {
      out = { ok, payload, error };
    },
  } as never);
  return out as unknown as { ok: boolean; payload: Record<string, unknown>; error: unknown };
}

describe("channel pairing → approval card", () => {
  it("a stranger's Discord DM creates an Approve/Deny card (Telegram + inbox) the agent can't approve", async () => {
    const { code, created } = await strangerDms();
    expect(created).toBe(true);
    const cards = listApprovalRequests({ status: "pending" });
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.sourceRef).toMatchObject({
      kind: PAIRING_APPROVAL_KIND,
      channel: "discord",
      code,
      senderId: DISCORD_USER,
    });
    expect(card.title).toBe("Let sampleuser message your agent on Discord?");
    expect(card.options).toEqual(["approve", "deny"]);
    // Only a person (Telegram operator / interactive app) may approve.
    expect(card.resolverPolicy?.approveVia).toEqual(["telegram", "ui"]);
    const byAgent = resolveApprovalRequest(card.id, {
      action: "approve",
      via: "mcp",
      actor: { kind: "rpc", clientMode: "backend" },
    });
    expect(byAgent.ok).toBe(false);
    expect(await readChannelAllowFromStore("discord")).toEqual([]);
  });

  it("approving the card from Telegram lets the sender in and tells them", async () => {
    await strangerDms();
    const card = listApprovalRequests({ status: "pending" })[0]!;
    const res = resolveApprovalRequest(card.id, {
      action: "approve",
      via: "telegram",
      by: "@owner",
      actor: { kind: "telegram-callback" },
    });
    expect(res.ok).toBe(true);
    await flush();
    expect(await readChannelAllowFromStore("discord")).toEqual([DISCORD_USER]);
    expect(await listChannelPairingRequests("discord")).toEqual([]);
    expect(notifyApproval).toHaveBeenCalledWith(expect.objectContaining({ id: DISCORD_USER }));
  });

  it("denying removes the request without allowing the sender", async () => {
    await strangerDms();
    const card = listApprovalRequests({ status: "pending" })[0]!;
    resolveApprovalRequest(card.id, { action: "deny", via: "ui", actor: { kind: "rpc" } });
    await flush();
    expect(await listChannelPairingRequests("discord")).toEqual([]);
    expect(await readChannelAllowFromStore("discord")).toEqual([]);
    expect(notifyApproval).not.toHaveBeenCalled();
  });

  it("lists pending requests across channels with name, avatar and card id", async () => {
    await strangerDms();
    const list = await listPendingChannelAccessRequests();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      channel: "discord",
      channelLabel: "Discord",
      id: DISCORD_USER,
      name: "sampleuser",
      avatarUrl: "https://cdn.discordapp.com/a.png",
    });
    expect(list[0]!.approvalId).toBeTruthy();
  });
});

describe("no duplicate cards after a decision", () => {
  it("a list right after approval doesn't re-card the request; a gone request's card closes", async () => {
    const { code } = await strangerDms();
    const card = listApprovalRequests({ status: "pending" })[0]!;
    resolveApprovalRequest(card.id, {
      action: "approve",
      via: "telegram",
      actor: { kind: "telegram-callback" },
    });
    // Before the async grant removed it, the store still lists the request.
    const listed = await listPendingChannelAccessRequests();
    expect(listed.find((r) => r.code === code)).toBeUndefined();
    await flush();
    expect(listApprovalRequests({ status: "pending" })).toHaveLength(0);

    // A card whose request disappeared (approved from the CLI) is closed on list.
    const second = await upsertChannelPairingRequest({
      channel: "discord",
      id: "200000000000000002",
    });
    expect(listApprovalRequests({ status: "pending" })).toHaveLength(1);
    const { approveChannelPairingCode } = await import("./pairing-store.js");
    await approveChannelPairingCode({ channel: "discord", code: second.code });
    await listPendingChannelAccessRequests();
    expect(listApprovalRequests({ status: "pending" })).toHaveLength(0);
  });
});

describe("channels.pairing.* RPCs", () => {
  it("channels.pairing.list + approve from the app (webchat client)", async () => {
    const { code } = await strangerDms();
    const listed = await call("channels.pairing.list", {}, webchatClient());
    expect(listed.ok).toBe(true);
    expect((listed.payload.requests as unknown[]).length).toBe(1);

    const approved = await call(
      "channels.pairing.approve",
      { channel: "discord", code },
      webchatClient(),
    );
    expect(approved.payload).toMatchObject({ ok: true, id: DISCORD_USER });
    await flush();
    expect(await readChannelAllowFromStore("discord")).toEqual([DISCORD_USER]);
    expect(listApprovalRequests({ status: "pending" })).toHaveLength(0);
  });

  it("an agent / backend client gets approval_required instead of approving", async () => {
    const { code } = await strangerDms();
    const res = await call(
      "channels.pairing.approve",
      { channel: "discord", code },
      backendClient(),
    );
    expect(res.payload).toMatchObject({ ok: false, status: "approval_required" });
    expect(await readChannelAllowFromStore("discord")).toEqual([]);
  });

  it("an expired or unknown code says so plainly", async () => {
    const res = await call(
      "channels.pairing.approve",
      { channel: "discord", code: "NOPE1234" },
      webchatClient(),
    );
    expect(res.payload).toMatchObject({ ok: false, error: "not_found" });
  });

  it("allowlist editor RPCs: get shows DM policy, remove drops an approved sender", async () => {
    await strangerDms();
    const card = listApprovalRequests({ status: "pending" })[0]!;
    resolveApprovalRequest(card.id, {
      action: "approve",
      via: "telegram",
      actor: { kind: "telegram-callback" },
    });
    await flush();
    const got = await call("channels.allowlist.get", { channel: "discord" }, webchatClient());
    expect(got.payload).toMatchObject({ ok: true, dmPolicy: "pairing", approved: [DISCORD_USER] });
    expect(got.payload.policyPath).toBe("channels.discord.dm.policy");

    const blocked = await call(
      "channels.allowlist.remove",
      { channel: "discord", entry: DISCORD_USER },
      backendClient(),
    );
    expect(blocked.payload).toMatchObject({ ok: false });
    const removed = await call(
      "channels.allowlist.remove",
      { channel: "discord", entry: DISCORD_USER },
      webchatClient(),
    );
    expect(removed.payload).toMatchObject({ ok: true, changed: true, approved: [] });
  });
});

describe("DM reply to the stranger", () => {
  it("says to wait for the owner, never a CLI command", () => {
    const text = buildPairingReply({
      channel: "discord",
      idLine: `Your Discord user id: ${DISCORD_USER}`,
      code: "ABCD2345",
    });
    expect(text).toContain("Waiting for the owner to approve you");
    expect(text).toContain(DISCORD_USER);
    expect(text).not.toMatch(/infinibot pairing|access not configured/);
  });
});
