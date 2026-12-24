import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetChatQueueRuntimeForTest,
  acceptBusyChatMessage,
  ChatQueueStore,
  chatQueueSnapshot,
  drainChatQueue,
  normalizeChatDeliveryMode,
  pauseChatQueueOnStop,
  registerChatQueueAborter,
  registerChatQueueBusyProbe,
  registerChatQueueDispatcher,
  registerChatQueueSteerer,
  resolveChatDeliveryDefault,
  sendQueuedNow,
  bindChatQueueTransport,
  type ChatQueueItem,
} from "./chat-queue.js";
import { isChatStopCommandText } from "./chat-abort.js";

const KEY = "agent:main:webchat-test";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "chat-queue-test-"));
}

function base(message: string, extra?: Partial<ChatQueueItem>) {
  return { sessionKey: KEY, message, rpc: "chat.send" as const, mode: "queue" as const, ...extra };
}

describe("ChatQueueStore", () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps FIFO order and shifts from the head", () => {
    const s = new ChatQueueStore(dir);
    s.enqueue(base("one"));
    s.enqueue(base("two"));
    s.enqueue(base("three"));
    expect(s.list(KEY).map((i) => i.message)).toEqual(["one", "two", "three"]);
    expect(s.shift(KEY)?.message).toBe("one");
    expect(s.shift(KEY)?.message).toBe("two");
    expect(s.list(KEY).map((i) => i.message)).toEqual(["three"]);
  });

  it("is idempotent on id (a retried send never queues twice)", () => {
    const s = new ChatQueueStore(dir);
    s.enqueue(base("hi", { id: "k1" }));
    s.enqueue(base("hi", { id: "k1" }));
    expect(s.list(KEY)).toHaveLength(1);
  });

  it("persists items, attachments and the paused flag across a reload", () => {
    const s = new ChatQueueStore(dir);
    s.enqueue(base("first"));
    s.enqueue(
      base("with image", {
        attachments: [{ type: "image", mimeType: "image/png", fileName: "a.png", content: "AAAA" }],
      }),
    );
    s.setPaused(KEY, true);
    const raw = fs.readFileSync(path.join(dir, "queue.json"), "utf8");
    expect(raw).not.toContain("AAAA"); // bytes live in a sidecar file
    const again = new ChatQueueStore(dir);
    const items = again.list(KEY);
    expect(items.map((i) => i.message)).toEqual(["first", "with image"]);
    expect(items[1].attachments).toEqual([
      { type: "image", mimeType: "image/png", fileName: "a.png", content: "AAAA" },
    ]);
    expect(again.isPaused(KEY)).toBe(true);
    // Draining removes the sidecar.
    again.shift(KEY);
    const id = again.shift(KEY)!.id;
    expect(fs.existsSync(path.join(dir, `att-${id}.json`))).toBe(false);
    expect(new ChatQueueStore(dir).list(KEY)).toEqual([]);
  });

  it("removes, edits and reorders", () => {
    const s = new ChatQueueStore(dir);
    const a = s.enqueue(base("a"));
    const b = s.enqueue(base("b"));
    const c = s.enqueue(base("c"));
    expect(s.remove(KEY, b.id)).toBe(true);
    expect(s.remove(KEY, "nope")).toBe(false);
    expect(s.list(KEY).map((i) => i.message)).toEqual(["a", "c"]);

    s.edit(KEY, a.id, { message: "a (edited)", mode: "steer" });
    expect(s.list(KEY)[0]).toMatchObject({ message: "a (edited)", mode: "steer" });

    const d = s.enqueue(base("d"));
    s.reorder(KEY, { ids: [d.id, a.id] }); // c is missing → keeps its place at the end
    expect(s.list(KEY).map((i) => i.message)).toEqual(["d", "a (edited)", "c"]);
    s.reorder(KEY, { id: c.id, toIndex: 0 });
    expect(s.list(KEY).map((i) => i.message)).toEqual(["c", "d", "a (edited)"]);
    // Survives reload in the new order.
    expect(new ChatQueueStore(dir).list(KEY).map((i) => i.message)).toEqual([
      "c",
      "d",
      "a (edited)",
    ]);
    expect(s.clear(KEY)).toBe(3);
    expect(s.list(KEY)).toEqual([]);
  });
});

describe("delivery mode config", () => {
  it("defaults to queue", () => {
    expect(resolveChatDeliveryDefault(undefined)).toBe("queue");
    expect(resolveChatDeliveryDefault({} as never)).toBe("queue");
    expect(resolveChatDeliveryDefault({ messages: { queue: { mode: "collect" } } } as never)).toBe(
      "queue",
    );
  });
  it("maps messages.queue.mode and honours messages.queue.chatMode", () => {
    expect(
      resolveChatDeliveryDefault({ messages: { queue: { mode: "interrupt" } } } as never),
    ).toBe("interrupt");
    expect(resolveChatDeliveryDefault({ messages: { queue: { mode: "steer" } } } as never)).toBe(
      "steer",
    );
    expect(resolveChatDeliveryDefault({ messages: { queue: { mode: "queue" } } } as never)).toBe(
      "queue",
    );
    expect(
      resolveChatDeliveryDefault({
        messages: { queue: { mode: "interrupt", chatMode: "queue" } },
      } as never),
    ).toBe("queue");
  });
  it("normalizes per-message modes", () => {
    expect(normalizeChatDeliveryMode("Queue")).toBe("queue");
    expect(normalizeChatDeliveryMode("steer")).toBe("steer");
    expect(normalizeChatDeliveryMode("interrupt")).toBe("interrupt");
    expect(normalizeChatDeliveryMode("bogus")).toBeUndefined();
  });
});

describe("queue runtime", () => {
  let dir: string;
  let busy: boolean;
  let dispatched: string[];
  let aborts: number;
  let steerOk: boolean;
  let steered: string[];
  let events: Array<{ event: string; payload: any }>;

  beforeEach(() => {
    dir = tmpDir();
    __resetChatQueueRuntimeForTest(dir);
    busy = false;
    dispatched = [];
    aborts = 0;
    steerOk = false;
    steered = [];
    events = [];
    registerChatQueueBusyProbe(() => busy);
    registerChatQueueAborter(() => {
      aborts += 1;
      busy = false;
      return true;
    });
    registerChatQueueSteerer((_k, msg) => {
      if (!steerOk) return false;
      steered.push(msg);
      return true;
    });
    registerChatQueueDispatcher("chat.send", async (item) => {
      dispatched.push(item.message);
      busy = true; // the dispatched run is now the active turn
      return { ok: true };
    });
    bindChatQueueTransport({
      broadcast: (event, payload) => events.push({ event, payload }),
      requestOpts: { fake: true },
    });
  });

  afterEach(() => {
    __resetChatQueueRuntimeForTest(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  it("queue mode: holds messages while busy and drains FIFO when each turn ends", async () => {
    busy = true;
    const r1 = acceptBusyChatMessage(base("second"));
    const r2 = acceptBusyChatMessage(base("third"));
    expect(r1).toMatchObject({ status: "queued", position: 1 });
    expect(r2).toMatchObject({ status: "queued", position: 2 });
    expect(aborts).toBe(0); // never interrupts
    expect(chatQueueSnapshot(KEY).items.map((i) => i.message)).toEqual(["second", "third"]);
    expect(events.at(-1)).toMatchObject({ event: "chat.queue", payload: { sessionKey: KEY } });
    expect(events.at(-1)!.payload.items).toHaveLength(2);

    // Still busy → drain does nothing.
    expect(await drainChatQueue(KEY)).toBeUndefined();
    expect(dispatched).toEqual([]);

    busy = false; // turn 1 ends
    expect((await drainChatQueue(KEY))?.message).toBe("second");
    expect(await drainChatQueue(KEY)).toBeUndefined(); // "second" is now running
    busy = false; // turn 2 ends
    expect((await drainChatQueue(KEY))?.message).toBe("third");
    expect(dispatched).toEqual(["second", "third"]);
    expect(chatQueueSnapshot(KEY).items).toEqual([]);
    const dispatchedEvents = events.filter((e) => e.payload?.dispatched);
    expect(dispatchedEvents.map((e) => e.payload.dispatched.message)).toEqual(["second", "third"]);
  });

  it("interrupt mode: aborts the turn and runs the message next (ahead of queued ones)", async () => {
    busy = true;
    acceptBusyChatMessage(base("queued"));
    const out = acceptBusyChatMessage(base("urgent", { mode: "interrupt" }));
    expect(out).toMatchObject({ status: "queued", position: 1, interrupted: true });
    expect(aborts).toBe(1);
    await drainChatQueue(KEY);
    expect(dispatched).toEqual(["urgent"]);
  });

  it("steer mode: injects into the running turn when it can", () => {
    busy = true;
    steerOk = true;
    const out = acceptBusyChatMessage(base("use the other file", { mode: "steer" }));
    expect(out.status).toBe("steered");
    expect(steered).toEqual(["use the other file"]);
    expect(aborts).toBe(0);
    expect(chatQueueSnapshot(KEY).items).toEqual([]);
    expect(events.some((e) => e.payload?.steered?.message === "use the other file")).toBe(true);
  });

  it("steer mode: falls back to the head of the queue when the run can't steer", async () => {
    busy = true;
    steerOk = false;
    acceptBusyChatMessage(base("later"));
    const out = acceptBusyChatMessage(base("next please", { mode: "steer" }));
    expect(out).toMatchObject({ status: "queued", position: 1 });
    expect(aborts).toBe(0);
    busy = false;
    await drainChatQueue(KEY);
    expect(dispatched).toEqual(["next please"]);
  });

  it("stop pauses the queue; resume / send-now continue it", async () => {
    busy = true;
    const a = acceptBusyChatMessage(base("a"));
    acceptBusyChatMessage(base("b"));
    pauseChatQueueOnStop(KEY);
    busy = false;
    expect(await drainChatQueue(KEY)).toBeUndefined();
    expect(chatQueueSnapshot(KEY).paused).toBe(true);
    // send-now on an idle session runs that item immediately and unpauses.
    const b = chatQueueSnapshot(KEY).items[1];
    const res = await sendQueuedNow(KEY, b.id, "interrupt");
    expect(res).toMatchObject({ ok: true, status: "dispatched" });
    expect(dispatched).toEqual(["b"]);
    expect(chatQueueSnapshot(KEY).paused).toBe(false);
    expect(a.status === "queued" && chatQueueSnapshot(KEY).items[0].id === a.item.id).toBe(true);
  });

  it("send now (interrupt) while busy moves the item to the head and aborts", async () => {
    busy = true;
    acceptBusyChatMessage(base("x"));
    acceptBusyChatMessage(base("y"));
    const y = chatQueueSnapshot(KEY).items[1];
    const res = await sendQueuedNow(KEY, y.id, "interrupt");
    expect(res).toMatchObject({ ok: true, status: "queued" });
    expect(aborts).toBe(1);
    await drainChatQueue(KEY);
    expect(dispatched).toEqual(["y"]);
  });

  it("a failed dispatch is reported and the queue moves on", async () => {
    registerChatQueueDispatcher("chat.send", async (item) => {
      dispatched.push(item.message);
      return item.message === "bad" ? { ok: false, error: "nope" } : { ok: true };
    });
    busy = true;
    acceptBusyChatMessage(base("bad"));
    acceptBusyChatMessage(base("good"));
    busy = false;
    await drainChatQueue(KEY);
    expect(events.some((e) => e.event === "chat" && e.payload.state === "error")).toBe(true);
    await drainChatQueue(KEY);
    expect(dispatched).toEqual(["bad", "good"]);
  });

  it("survives a gateway restart: persisted items drain once a client binds", async () => {
    busy = true;
    acceptBusyChatMessage(base("before restart"));
    // "Restart": new runtime over the same dir, no request context yet.
    __resetChatQueueRuntimeForTest(dir);
    busy = false;
    registerChatQueueBusyProbe(() => busy);
    registerChatQueueDispatcher("chat.send", async (item) => {
      dispatched.push(item.message);
      return { ok: true };
    });
    expect(await drainChatQueue(KEY)).toBeUndefined(); // not bound yet → keeps the item
    expect(chatQueueSnapshot(KEY).items).toHaveLength(1);
    bindChatQueueTransport({ broadcast: () => {}, requestOpts: { fake: true } });
    await drainChatQueue(KEY);
    expect(dispatched).toEqual(["before restart"]);
  });
});

describe("stop words still abort", () => {
  it.each(["/stop", "stop", "STOP", "esc", "abort", "wait", "exit", "interrupt"])(
    "%s is a stop command",
    (w) => {
      expect(isChatStopCommandText(w)).toBe(true);
    },
  );
  it("normal text is not", () => {
    expect(isChatStopCommandText("stop the server after the build")).toBe(false);
  });
});
