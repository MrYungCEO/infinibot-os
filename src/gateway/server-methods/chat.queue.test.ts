/**
 * chat.send × message queue: a message for a busy session is queued (not an
 * interrupt), drains FIFO when the turn ends, stop words still abort (and
 * pause the queue), and `delivery: "interrupt"` is the explicit opt-in.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Pending = { body: string; resolve: () => void; signal: AbortSignal };
const runs: Pending[] = [];

vi.mock("../../auto-reply/dispatch.js", () => ({
  dispatchInboundMessage: (opts: {
    ctx: { Body: string };
    replyOptions: { abortSignal: AbortSignal; onAgentRunStart?: () => void };
  }) => {
    opts.replyOptions.onAgentRunStart?.();
    return new Promise<void>((resolve) => {
      const p: Pending = { body: opts.ctx.Body, resolve, signal: opts.replyOptions.abortSignal };
      runs.push(p);
      opts.replyOptions.abortSignal.addEventListener("abort", () => resolve());
    });
  },
}));
vi.mock("../../license/chat-counter.js", () => ({
  consumeChatSend: () => ({ allowed: true }),
}));

const { chatHandlers } = await import("./chat.js");
const { chatQueueHandlers } = await import("./chat-queue.js");
const { __resetChatQueueRuntimeForTest, chatQueueSnapshot } = await import("../chat-queue.js");

const KEY = "agent:main:webchat-queue-test";

function makeContext() {
  const events: Array<{ event: string; payload: any }> = [];
  const context = {
    chatAbortControllers: new Map(),
    chatAbortedRuns: new Map(),
    chatRunBuffers: new Map(),
    chatDeltaSentAt: new Map(),
    agentRunSeq: new Map(),
    dedupe: new Map(),
    addChatRun: () => undefined,
    removeChatRun: () => undefined,
    broadcast: (event: string, payload: unknown) => events.push({ event, payload }),
    nodeSendToSession: () => undefined,
    logGateway: { warn: () => undefined, info: () => undefined, debug: () => undefined },
  };
  return { context, events };
}

async function send(
  c: ReturnType<typeof makeContext>,
  message: string,
  id: string,
  extra: Record<string, unknown> = {},
) {
  let out: { ok: boolean; payload?: any; error?: any } | null = null;
  const params = { sessionKey: KEY, message, idempotencyKey: id, ...extra };
  await chatHandlers["chat.send"]({
    req: { id: `req-${id}`, method: "chat.send", params } as never,
    params,
    client: null,
    isWebchatConnect: () => false,
    respond: (ok: boolean, payload?: unknown, error?: unknown) => (out = { ok, payload, error }),
    context: c.context as never,
  });
  return out!;
}

const tick = (ms = 150) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  runs.length = 0;
  __resetChatQueueRuntimeForTest(fs.mkdtempSync(path.join(os.tmpdir(), "chatq-")), {
    keepWiring: true,
  });
});
afterEach(() => {
  for (const r of runs) r.resolve();
});

describe("chat.send with a busy session", () => {
  it("queues follow-ups instead of interrupting, then runs them in order", async () => {
    const c = makeContext();
    expect((await send(c, "long task", "r1")).payload).toMatchObject({ status: "started" });
    await tick(20);
    expect(runs.map((r) => r.body)).toEqual(["long task"]);

    const two = await send(c, "second", "r2");
    const three = await send(c, "third", "r3");
    expect(two.payload).toMatchObject({ status: "queued", position: 1, mode: "queue" });
    expect(three.payload).toMatchObject({ status: "queued", position: 2 });
    expect(runs[0].signal.aborted).toBe(false); // not interrupted
    expect(chatQueueSnapshot(KEY).items.map((i) => i.message)).toEqual(["second", "third"]);
    const qEvents = c.events.filter((e) => e.event === "chat.queue");
    expect(qEvents.at(-1)!.payload.items).toHaveLength(2);

    runs[0].resolve(); // turn 1 ends
    await tick();
    expect(runs.map((r) => r.body)).toEqual(["long task", "second"]);
    expect(chatQueueSnapshot(KEY).items.map((i) => i.message)).toEqual(["third"]);

    runs[1].resolve();
    await tick();
    expect(runs.map((r) => r.body)).toEqual(["long task", "second", "third"]);
    expect(chatQueueSnapshot(KEY).items).toEqual([]);
    const dispatched = c.events
      .filter((e) => e.event === "chat.queue" && e.payload.dispatched)
      .map((e) => e.payload.dispatched.message);
    expect(dispatched).toEqual(["second", "third"]);
  });

  it("a retried idempotencyKey of the running turn is not queued again", async () => {
    const c = makeContext();
    await send(c, "long task", "same");
    await tick(20);
    const retry = await send(c, "long task", "same");
    expect(retry.payload).toMatchObject({ status: "in_flight" });
    expect(chatQueueSnapshot(KEY).items).toEqual([]);
  });

  it("stop words still abort the turn (and pause the queue)", async () => {
    const c = makeContext();
    await send(c, "long task", "s1");
    await tick(20);
    await send(c, "queued msg", "s2");
    const stop = await send(c, "stop", "s3");
    expect(stop.payload).toMatchObject({ ok: true, aborted: true });
    expect(runs[0].signal.aborted).toBe(true);
    await tick();
    // Paused: the queued message waits for resume / send-now.
    expect(runs).toHaveLength(1);
    expect(chatQueueSnapshot(KEY)).toMatchObject({ paused: true });
    let resumed: any = null;
    await chatQueueHandlers["chat.queue.resume"]({
      params: { sessionKey: KEY },
      respond: (ok: boolean, payload?: unknown) => (resumed = { ok, payload }),
      context: c.context as never,
      req: {} as never,
      client: null,
      isWebchatConnect: () => false,
    });
    expect(resumed.ok).toBe(true);
    await tick();
    expect(runs.map((r) => r.body)).toEqual(["long task", "queued msg"]);
  });

  it('delivery "interrupt" is the explicit opt-in: aborts and runs the new message next', async () => {
    const c = makeContext();
    await send(c, "long task", "i1");
    await tick(20);
    await send(c, "later", "i2");
    const res = await send(c, "do this now", "i3", { delivery: "interrupt" });
    expect(res.payload).toMatchObject({ status: "queued", position: 1, interrupted: true });
    expect(runs[0].signal.aborted).toBe(true);
    await tick();
    expect(runs.map((r) => r.body)).toEqual(["long task", "do this now"]);
    expect(chatQueueSnapshot(KEY).items.map((i) => i.message)).toEqual(["later"]);
  });

  it("chat.queue.edit / reorder / remove change what runs next", async () => {
    const c = makeContext();
    await send(c, "long task", "e1");
    await tick(20);
    await send(c, "a", "e2");
    await send(c, "b", "e3");
    await send(c, "c", "e4");
    const call = async (method: string, params: Record<string, unknown>) => {
      let out: any = null;
      await chatQueueHandlers[method]({
        params: { sessionKey: KEY, ...params },
        respond: (ok: boolean, payload?: unknown, error?: unknown) =>
          (out = { ok, payload, error }),
        context: c.context as never,
        req: {} as never,
        client: null,
        isWebchatConnect: () => false,
      });
      return out;
    };
    expect((await call("chat.queue.edit", { id: "e2", message: "a2" })).ok).toBe(true);
    expect((await call("chat.queue.reorder", { ids: ["e4", "e2", "e3"] })).ok).toBe(true);
    expect((await call("chat.queue.remove", { id: "e3" })).payload.removed).toBe(true);
    const list = await call("chat.queue.list", {});
    expect(list.payload.items.map((i: any) => i.message)).toEqual(["c", "a2"]);
    runs[0].resolve();
    await tick();
    expect(runs.at(-1)!.body).toBe("c");
  });
});
