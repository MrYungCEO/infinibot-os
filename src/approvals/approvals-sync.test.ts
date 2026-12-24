/**
 * Cross-surface sync for the unified approval registry: one request, decided
 * from the phone (approvals.resolve over a mobile WS client), Telegram (inline
 * button) or the web app — every other surface sees the same winner, late
 * decisions after expiry are rejected with a clear message, and double taps /
 * races resolve exactly once.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetApprovalRegistry,
  createApprovalRequest,
  getApprovalRequest,
  onApprovalEvent,
  readApprovalAudit,
  type ApprovalEvent,
  type ApprovalRecord,
} from "../autonomy/approval-registry.js";
import type { InfinibotConfig } from "../config/config.js";
import { approvalsHandlers } from "../gateway/server-methods/approvals.js";
import { sendExpoPushMessages } from "../notifications/expo-push-client.js";
import {
  APPROVAL_PUSH_CATEGORY,
  approvalNotification,
  handleApprovalPushEvent,
} from "./push-approvals.js";
import {
  createTelegramApprovalNotifier,
  type ApprovalTelegramTransport,
} from "./telegram-approvals.js";

const OWNER = 111222333;
const owner = { id: OWNER, username: "boss" };
const MOBILE = { connect: { client: { id: "webchat", mode: "webchat", platform: "mobile" } } };
const WEB = { connect: { client: { id: "control-ui", mode: "webchat", platform: "web" } } };

type Res = {
  ok: boolean;
  error?: string;
  message?: string;
  duplicate?: boolean;
  record?: ApprovalRecord;
};

async function rpc(method: string, params: Record<string, unknown>, client: unknown = MOBILE) {
  let out: unknown;
  await (approvalsHandlers[method] as (a: unknown) => unknown)({
    params,
    client,
    respond: (ok: boolean, payload: unknown, err: unknown) => {
      out = ok ? payload : { rpcError: err };
    },
  });
  return out as Res & { approvals?: ApprovalRecord[]; serverNow?: number };
}

function surfaces() {
  // Telegram (fake Bot API transport).
  const sent: Array<{ messageId: number; html: string }> = [];
  const edited: Array<{ messageId: number; html: string; keyboard: unknown }> = [];
  let nextId = 100;
  const transport: ApprovalTelegramTransport = {
    async send(_chatId, html) {
      const messageId = nextId++;
      sent.push({ messageId, html });
      return { messageId };
    },
    async edit(_chatId, messageId, html, keyboard) {
      edited.push({ messageId, html, keyboard });
    },
  };
  const config = {
    channels: { telegram: { defaultChatId: String(OWNER), allowFrom: [String(OWNER)] } },
    approvals: { telegram: { digestWindowMs: 0, minIntervalMs: 0 } },
  } as InfinibotConfig;
  const telegram = createTelegramApprovalNotifier({ getConfig: () => config, transport });

  // Web / mobile WS clients see exactly what the gateway broadcasts.
  const wsEvents: ApprovalEvent[] = [];
  // Phone push: requested notifications + data-only resolved messages.
  const pushes: unknown[] = [];
  const resolvedPushes: ApprovalRecord[] = [];
  const offs = [
    onApprovalEvent((e) => telegram.handleEvent(e)),
    onApprovalEvent((e) => {
      wsEvents.push({ type: e.type, record: { ...e.record } });
    }),
    onApprovalEvent((e) =>
      handleApprovalPushEvent(
        e,
        async (n) => {
          pushes.push(n);
        },
        async (r) => {
          resolvedPushes.push({ ...r });
        },
      ),
    ),
  ];
  return {
    telegram,
    sent,
    edited,
    wsEvents,
    pushes,
    resolvedPushes,
    off: () => offs.forEach((o) => o()),
  };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "apr-sync-"));
  _resetApprovalRegistry({ dir });
});
afterEach(() => {
  vi.useRealTimers();
  _resetApprovalRegistry();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("approval sync across mobile + Telegram + web", () => {
  it("a phone decision closes the Telegram card and the web inbox, naming who and when", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({
      source: "orchestrator",
      title: "Deploy to prod",
      details: "git push origin main",
      risk: "high",
      options: ["redirect"],
    });
    await s.telegram.drain();
    expect(s.sent).toHaveLength(1);
    expect(s.pushes).toHaveLength(1);
    expect(s.pushes[0]).toMatchObject({ pushCategoryId: APPROVAL_PUSH_CATEGORY });

    const res = await rpc("approvals.resolve", {
      id: rec.id,
      action: "approve",
      by: "Owner phone",
    });
    expect(res).toMatchObject({ ok: true });
    await s.telegram.drain();

    const stored = getApprovalRequest(rec.id)!;
    expect(stored).toMatchObject({
      status: "approved",
      decidedVia: "mobile",
      decidedBy: "Owner phone",
    });
    expect(stored.decidedAt).toEqual(expect.any(Number));
    // Telegram: card edited in place, buttons gone, shows who + where.
    expect(s.edited).toHaveLength(1);
    expect(s.edited[0].messageId).toBe(s.sent[0].messageId);
    expect(s.edited[0].keyboard).toBeNull();
    expect(s.edited[0].html).toContain("by Owner phone via InfiniBot app at");
    // Web / other phones: one resolved WS event + one data-only push.
    expect(s.wsEvents.map((e) => e.type)).toEqual(["requested", "resolved"]);
    expect(s.wsEvents[1].record).toMatchObject({ status: "approved", decidedVia: "mobile" });
    expect(s.resolvedPushes).toHaveLength(1);
    s.off();
  });

  it("a Telegram decision makes a later phone tap fail with who won", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Pay invoice" });
    await s.telegram.drain();
    const out = await s.telegram.handleCallback({
      data: `apv:d:${rec.id}`,
      from: owner,
      chatId: OWNER,
      messageId: s.sent[0].messageId,
    });
    expect(out.toast).toBe("Denied ❌");
    const late = await rpc("approvals.resolve", { id: rec.id, action: "approve" });
    expect(late).toMatchObject({ ok: false, error: "already_resolved" });
    expect(late.message).toMatch(/^Already denied by @boss via Telegram at \d\d:\d\d UTC\.$/);
    expect(getApprovalRequest(rec.id)!.status).toBe("denied");
    s.off();
  });

  it("a web decision is reported to a late Telegram tap", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Rotate key" });
    await s.telegram.drain();
    await rpc("approvals.resolve", { id: rec.id, action: "approve", by: "Ash" }, WEB);
    const out = await s.telegram.handleCallback({
      data: `apv:d:${rec.id}`,
      from: owner,
      chatId: OWNER,
      messageId: s.sent[0].messageId,
    });
    expect(out.toast).toMatch(/Already approved by Ash via the web app/);
    expect(getApprovalRequest(rec.id)!.status).toBe("approved");
    s.off();
  });

  it("double tap on the phone is idempotent: one decision, one event, both calls succeed", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Merge PR" });
    const [a, b] = await Promise.all([
      rpc("approvals.resolve", { id: rec.id, action: "approve", by: "Owner phone" }),
      rpc("approvals.resolve", { id: rec.id, action: "approve", by: "Owner phone" }),
    ]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true, duplicate: true });
    expect(s.wsEvents.filter((e) => e.type === "resolved")).toHaveLength(1);
    expect(s.resolvedPushes).toHaveLength(1);
    s.off();
  });

  it("race: phone approve vs Telegram deny resolve exactly once", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Drop table" });
    await s.telegram.drain();
    const [phone, tg] = await Promise.all([
      rpc("approvals.resolve", { id: rec.id, action: "approve", by: "Owner phone" }),
      s.telegram.handleCallback({
        data: `apv:d:${rec.id}`,
        from: owner,
        chatId: OWNER,
        messageId: s.sent[0].messageId,
      }),
    ]);
    await s.telegram.drain();
    const final = getApprovalRequest(rec.id)!;
    const resolvedEvents = s.wsEvents.filter((e) => e.type === "resolved");
    expect(resolvedEvents).toHaveLength(1);
    expect(resolvedEvents[0].record.status).toBe(final.status);
    if (final.status === "approved") {
      expect(phone.ok).toBe(true);
      expect(tg.toast).toMatch(/Already approved by Owner phone via the InfiniBot app/);
    } else {
      expect(final.status).toBe("denied");
      expect(phone).toMatchObject({ ok: false, error: "already_resolved" });
    }
    s.off();
  });

  it("a decision after expiry is rejected everywhere, even before the timer fires", async () => {
    let now = 1_000_000;
    _resetApprovalRegistry({ dir, now: () => now });
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Late", timeoutMs: 60_000 });
    await s.telegram.drain();
    now += 61_000; // clock jumped (sleep) — expiry timer has not run yet
    const late = await rpc("approvals.resolve", { id: rec.id, action: "approve" });
    expect(late).toMatchObject({ ok: false, error: "expired" });
    expect(late.message).toMatch(
      /expired at .* denied automatically, so your decision was not applied/,
    );
    expect(getApprovalRequest(rec.id)).toMatchObject({
      status: "denied",
      decidedVia: "system",
      reason: "expired",
    });
    await s.telegram.drain();
    expect(s.edited.at(-1)!.html).toContain("Expired");
    // Telegram tap after expiry gets the same explanation.
    const tg = await s.telegram.handleCallback({
      data: `apv:a:${rec.id}`,
      from: owner,
      chatId: OWNER,
      messageId: s.sent[0].messageId,
    });
    expect(tg.toast).toMatch(/expired/);
    expect(s.resolvedPushes).toHaveLength(1);
    const events = readApprovalAudit().map((e) => e.event);
    expect(events).toEqual([
      "requested",
      "resolved",
      "late_decision_rejected",
      "late_decision_rejected",
    ]);
    s.off();
  });

  it("the expiry timer denies and notifies every surface", async () => {
    vi.useFakeTimers();
    const s = surfaces();
    const rec = createApprovalRequest({ source: "orchestrator", title: "Timer", timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_100);
    await s.telegram.drain();
    expect(getApprovalRequest(rec.id)).toMatchObject({ status: "denied", reason: "expired" });
    expect(s.wsEvents.map((e) => e.type)).toEqual(["requested", "resolved"]);
    expect(s.resolvedPushes[0]).toMatchObject({ reason: "expired" });
    s.off();
  });

  it("redirect needs instructions; with them the note reaches every surface", async () => {
    const s = surfaces();
    const rec = createApprovalRequest({
      source: "orchestrator",
      title: "Plan",
      options: ["redirect"],
    });
    const bare = await rpc("approvals.resolve", { id: rec.id, action: "redirect" });
    expect(bare).toMatchObject({ ok: false, error: "note_required" });
    expect(getApprovalRequest(rec.id)!.status).toBe("pending");
    const ok = await rpc("approvals.resolve", {
      id: rec.id,
      action: "redirect",
      note: "Use the staging DB instead",
    });
    expect(ok).toMatchObject({ ok: true });
    expect(s.wsEvents.at(-1)!.record).toMatchObject({
      status: "redirected",
      note: "Use the staging DB instead",
    });
    s.off();
  });

  it("reconnect catch-up: approvals.list since=<serverNow> returns only what changed", async () => {
    let now = 5_000;
    _resetApprovalRegistry({ dir, now: () => now });
    const a = createApprovalRequest({ source: "orchestrator", title: "A" });
    createApprovalRequest({ source: "orchestrator", title: "B" });
    const first = await rpc("approvals.list", { status: "all" });
    expect(first.approvals).toHaveLength(2);
    expect(first.serverNow).toEqual(expect.any(Number));
    const mark = now;
    // While the phone was offline: A got approved on Telegram, C arrived.
    now += 1_000;
    await rpc("approvals.resolve", { id: a.id, action: "approve", by: "@boss", via: "chat" });
    createApprovalRequest({ source: "orchestrator", title: "C" });
    const delta = await rpc("approvals.list", { status: "all", since: mark });
    expect(delta.approvals!.map((r) => r.title).toSorted()).toEqual(["A", "C"]);
  });

  it("the request push carries action buttons, expiry and the deep link", () => {
    const rec = createApprovalRequest({ source: "orchestrator", title: "Ship", risk: "critical" });
    const n = approvalNotification(rec);
    expect(n).toMatchObject({
      pushCategoryId: "approval",
      deepLink: `infinibot://approvals/${rec.id}`,
      expiresAt: rec.expiresAt,
      data: { type: "approval.requested", approvalId: rec.id, risk: "critical" },
    });
  });
});

describe("push delivery retries", () => {
  const msg = (to: string) => ({ to, title: "t", body: "b" });
  const ok = (n: number, extra: unknown[] = []) =>
    new Response(JSON.stringify({ data: [...Array(n).fill({ status: "ok" }), ...extra] }), {
      status: 200,
    });

  it("retries 5xx and network errors with backoff, then succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("down", { status: 503 }))
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(ok(2));
    const sleeps: number[] = [];
    const r = await sendExpoPushMessages([msg("a"), msg("b")], {
      fetchImpl: fetchImpl as never,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(r).toMatchObject({ sent: 2, failed: 0, retries: 2 });
    expect(sleeps).toEqual([500, 2000]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("re-sends only the transiently failed messages; DeviceNotRegistered is reported", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { status: "ok" },
              { status: "error", details: { error: "MessageRateExceeded" } },
              { status: "error", details: { error: "DeviceNotRegistered" } },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(ok(1));
    const r = await sendExpoPushMessages([msg("a"), msg("b"), msg("c")], {
      fetchImpl: fetchImpl as never,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ sent: 2, failed: 0, invalidTokens: ["c"] });
    const second = JSON.parse((fetchImpl.mock.calls[1][1] as RequestInit).body as string);
    expect(second.map((m: { to: string }) => m.to)).toEqual(["b"]);
  });

  it("gives up after 3 attempts and does not retry a 400", async () => {
    const down = vi.fn().mockResolvedValue(new Response("x", { status: 502 }));
    const r = await sendExpoPushMessages([msg("a")], {
      fetchImpl: down as never,
      sleep: async () => {},
    });
    expect(r).toMatchObject({ sent: 0, failed: 1, retries: 2 });
    expect(down).toHaveBeenCalledTimes(3);
    const bad = vi.fn().mockResolvedValue(new Response("x", { status: 400 }));
    const r2 = await sendExpoPushMessages([msg("a")], {
      fetchImpl: bad as never,
      sleep: async () => {},
    });
    expect(r2).toMatchObject({ failed: 1, retries: 0 });
    expect(bad).toHaveBeenCalledTimes(1);
  });
});
