/**
 * Telegram reliability (2026-11-04 incident): drives the REAL grammY bot from
 * createTelegramBot() with bot.handleUpdate(); only the Bot API wire (an API
 * transformer) and the agent turn (getReplyFromConfig) are mocked.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sessionStorePath } = vi.hoisted(() => ({
  sessionStorePath: `/tmp/infinibot-telegram-rel-${Math.random().toString(16).slice(2)}.json`,
}));

const baseCfg = {
  channels: { telegram: { dmPolicy: "open", allowFrom: ["*"] } },
  commands: { native: false, nativeSkills: false },
  messages: { inbound: { debounceMs: 0 } },
};
const { loadConfig } = vi.hoisted(() => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock("../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/config.js")>();
  return { ...actual, loadConfig };
});
vi.mock("../config/sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/sessions.js")>();
  return { ...actual, resolveStorePath: vi.fn((p) => p ?? sessionStorePath) };
});
vi.mock("./pairing-store.js", () => ({
  readTelegramAllowFromStore: vi.fn(async () => [] as string[]),
  upsertTelegramPairingRequest: vi.fn(async () => ({ code: "X", created: true })),
}));
const { offerSetup } = vi.hoisted(() => ({ offerSetup: vi.fn(() => false) }));
vi.mock("./setup/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./setup/index.js")>();
  return { ...actual, offerTelegramSetupUpdate: offerSetup };
});

type ReplyImpl = (ctx: { Body?: string; From?: string }) => Promise<unknown>;
const { replyState } = vi.hoisted(() => ({
  replyState: { impl: null as null | ReplyImpl, calls: [] as string[] },
}));
vi.mock("../auto-reply/reply.js", () => ({
  getReplyFromConfig: vi.fn(async (ctx: { Body?: string; RawBody?: string }) => {
    replyState.calls.push(String(ctx.RawBody ?? ctx.Body ?? ""));
    return replyState.impl ? replyState.impl(ctx) : { text: `echo ${ctx.Body}` };
  }),
}));

import { createTelegramBot } from "./bot.js";
import { createTelegramUpdateTracker, resetTelegramPollHealthForTest } from "./reliability.js";

const BOT_INFO = {
  id: 999,
  is_bot: true as const,
  first_name: "Bot",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

type Sent = { method: string; payload: Record<string, unknown> };

function makeBot(
  opts: Parameters<typeof createTelegramBot>[0] extends infer O ? Partial<O> : never,
) {
  const sent: Sent[] = [];
  const errors: string[] = [];
  const bot = createTelegramBot({
    token: "1:test",
    config: baseCfg as never,
    runtime: {
      log: () => {},
      error: (...a: unknown[]) => errors.push(a.map(String).join(" ")),
      exit: () => {
        throw new Error("exit");
      },
    } as never,
    ...opts,
  });
  bot.botInfo = BOT_INFO;
  bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    if (method === "sendMessage") {
      return {
        ok: true,
        result: {
          message_id: sent.length,
          date: 0,
          chat: { id: (payload as { chat_id: number }).chat_id, type: "private" },
          text: (payload as { text: string }).text,
        },
      } as never;
    }
    return { ok: true, result: true } as never;
  });
  return { bot, sent, errors };
}

let nextMsgId = 1;
function dm(updateId: number, chatId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: nextMsgId++,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: "private" as const, first_name: "U" },
      from: { id: chatId, is_bot: false, first_name: "U" },
      text,
    },
  };
}

const texts = (sent: Sent[], chatId: number) =>
  sent
    .filter((s) => s.method === "sendMessage" && Number(s.payload.chat_id) === chatId)
    .map((s) => String(s.payload.text));

const flush = () => new Promise((r) => setTimeout(r, 0));

async function until(cond: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 5));
  }
}

// Generous timeouts: these assert behaviour, not speed; the first update pays
// for dynamic imports, which is slow on a loaded host.
vi.setConfig({ testTimeout: 60_000 });

describe("telegram reliability", () => {
  beforeEach(() => {
    loadConfig.mockReturnValue(baseCfg);
    replyState.impl = null;
    replyState.calls = [];
    offerSetup.mockReset();
    offerSetup.mockReturnValue(false);
    resetTelegramPollHealthForTest();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers a plain DM (baseline)", async () => {
    const { bot, sent } = makeBot({});
    await bot.handleUpdate(dm(10, 501, "hi") as never);
    expect(texts(sent, 501).some((t) => t.includes("echo"))).toBe(true);
  });

  it("does not silently drop a message queued behind a busy lane after a later update finished", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    replyState.impl = async (ctx) => {
      if (String(ctx.Body).includes("slow")) await gate;
      return { text: `echo ${ctx.Body}` };
    };
    const { bot, sent } = makeBot({ updateOffset: { lastUpdateId: 100, onUpdateId: () => {} } });
    const a = bot.handleUpdate(dm(101, 601, "slow one") as never); // holds chat 601's lane
    await until(() => replyState.calls.length === 1);
    const b = bot.handleUpdate(dm(102, 601, "queued two") as never); // waits in lane
    await bot.handleUpdate(dm(103, 602, "other chat") as never); // finishes first (higher id)
    release();
    await Promise.all([a, b]);
    expect(replyState.calls.some((c) => c.includes("queued two"))).toBe(true);
    expect(texts(sent, 601).some((t) => t.includes("queued two"))).toBe(true);
  });

  it("replies with the error instead of going silent when the agent turn throws", async () => {
    replyState.impl = async () => {
      throw new Error("model exploded");
    };
    const { bot, sent } = makeBot({});
    await bot.handleUpdate(dm(20, 701, "hello") as never);
    await until(() => texts(sent, 701).length > 0);
    const replies = texts(sent, 701);
    expect(replies.join("\n")).toMatch(/Hit an error|⚠️/);
  });

  it("a RangeError thrown in middleware is logged WITH a stack and the user is told", async () => {
    offerSetup.mockImplementation(() => {
      const recurse = (n: number): number => recurse(n + 1) + 1;
      return Boolean(recurse(0)); // Maximum call stack size exceeded
    });
    const { bot, sent, errors } = makeBot({});
    await bot.handleUpdate(dm(30, 801, "hi") as never);
    const replies = texts(sent, 801);
    expect(replies.length).toBe(1);
    expect(replies[0]).toContain("RangeError: Maximum call stack size exceeded");
    // No silent bot.catch: the guard logged (via subsystem logger) — and if it
    // reaches bot.catch the runtime line carries frames, not just .message.
    for (const line of errors.filter((l) => l.includes("telegram bot error"))) {
      expect(line).toMatch(/\n\s+at /);
    }
  });

  it("frees a stuck lane after the lane timeout so new messages get answered", async () => {
    replyState.impl = async (ctx) => {
      if (String(ctx.Body).includes("hang")) await new Promise(() => {}); // never resolves
      return { text: `echo ${ctx.Body}` };
    };
    const { bot, sent } = makeBot({ laneTimeoutMs: 80, queuedAckMs: 0 });
    void bot.handleUpdate(dm(40, 901, "hang forever") as never);
    await until(() => replyState.calls.length === 1);
    const t0 = Date.now();
    await bot.handleUpdate(dm(41, 901, "are you there") as never);
    // Without the lane timeout this await never returns (pre-fix: 120 s test timeout).
    expect(Date.now() - t0).toBeLessThan(15_000);
    const replies = texts(sent, 901);
    expect(replies.some((t) => t.includes("looks stuck"))).toBe(true);
    expect(replies.some((t) => t.includes("echo") && t.includes("are you there"))).toBe(true);
  });

  it("handles an update far below the stored offset (Telegram id reset after a week idle)", async () => {
    const { bot, sent } = makeBot({
      updateOffset: { lastUpdateId: 747233069, onUpdateId: () => {} },
    });
    await bot.handleUpdate(dm(512345, 1201, "after reset") as never);
    expect(texts(sent, 1201).some((t) => t.includes("after reset"))).toBe(true);
    // ...while a just-below id (restart re-delivery) is still deduped
    await bot.handleUpdate(dm(747233060, 1202, "redelivered") as never);
    expect(texts(sent, 1202)).toEqual([]);
  });

  it("persists the offset only after handling, contiguously (never past an unanswered update)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    replyState.impl = async (ctx) => {
      if (String(ctx.Body).includes("slow")) await gate;
      return { text: "ok" };
    };
    const persisted: number[] = [];
    const { bot } = makeBot({
      updateOffset: { lastUpdateId: 200, onUpdateId: (id) => void persisted.push(id) },
    });
    const a = bot.handleUpdate(dm(201, 1001, "slow") as never);
    await until(() => replyState.calls.length === 1);
    await bot.handleUpdate(dm(202, 1002, "fast") as never);
    await flush();
    // 202 finished but 201 is still being answered: nothing may be persisted
    // past 200, or a restart now would skip 201.
    expect(persisted.filter((id) => id >= 201)).toEqual([]);
    release();
    await a;
    await flush();
    expect(persisted.at(-1)).toBe(202);
  });
});

describe("update tracker journal (restart safety)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-journal-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("journals received updates until handled and carries unanswered ones into the next process", async () => {
    const journalPath = path.join(dir, "pending.json");
    const t1 = createTelegramUpdateTracker({ lastHandledId: 10, journalPath });
    t1.begin(11, { update_id: 11, message: { text: "a" } });
    t1.begin(12, { update_id: 12, message: { text: "b" } });
    t1.end(12);
    await t1.flush();
    // "crash" here: 11 was received but never answered
    const t2 = createTelegramUpdateTracker({ lastHandledId: 10, journalPath });
    expect(t2.carriedOver().map((e) => e.update_id)).toEqual([11]);
    expect(t2.watermark()).toBe(10);
    t2.begin(11, { update_id: 11, message: { text: "a" } });
    t2.end(11);
    await t2.flush();
    expect(t2.watermark()).toBe(11);
    const t3 = createTelegramUpdateTracker({ lastHandledId: 11, journalPath });
    expect(t3.carriedOver()).toEqual([]);
  });

  it("replays carried-over updates through the bot after a restart", async () => {
    const journalPath = path.join(dir, "pending.json");
    const t1 = createTelegramUpdateTracker({ lastHandledId: 300, journalPath });
    t1.begin(301, dm(301, 1101, "lost in restart"));
    await t1.flush();

    loadConfig.mockReturnValue(baseCfg);
    replyState.impl = null;
    replyState.calls = [];
    const persisted: number[] = [];
    const tracker = createTelegramUpdateTracker({
      lastHandledId: 300,
      journalPath,
      onWatermark: (id) => void persisted.push(id),
    });
    const { bot, sent } = makeBot({
      updateOffset: { lastUpdateId: 300, onUpdateId: () => {} },
      updateTracker: tracker,
    });
    const { replayJournaledTelegramUpdates } = await import("./monitor.js");
    const res = await replayJournaledTelegramUpdates({
      bot: bot as never,
      tracker,
      accountId: "default",
    });
    expect(res).toEqual({ replayed: 1, dropped: 0 });
    await until(() => texts(sent, 1101).length > 0);
    expect(texts(sent, 1101).join()).toContain("lost in restart");
    await until(() => persisted.includes(301));
  });
});
