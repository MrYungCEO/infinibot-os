import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  emptyPanelQueue,
  panelQueueAction,
  panelQueueEcho,
  panelSendAction,
  reducePanelQueueEvent,
  sendPanelQueuedMessage,
  SerialSendQueue,
} from "./panel-chat-queue";

const here = dirname(fileURLToPath(import.meta.url));
const KEY = "agent:main:grid-1";

describe("panelSendAction (grid chat panel composer)", () => {
  it("sends normally when idle", () => {
    expect(panelSendAction({ busy: false, message: "hi", hasAttachments: false })).toBe("send");
    expect(panelSendAction({ busy: false, message: "stop", hasAttachments: false })).toBe("send");
  });
  it("queues instead of dropping while a run is active", () => {
    expect(panelSendAction({ busy: true, message: "and also this", hasAttachments: false })).toBe("queue");
    expect(panelSendAction({ busy: true, message: "", hasAttachments: true })).toBe("queue");
  });
  it("stop words still stop mid-run", () => {
    for (const w of ["stop", "/stop", "Abort", " esc "]) {
      expect(panelSendAction({ busy: true, message: w, hasAttachments: false })).toBe("stop");
    }
    // …but not when an attachment rides along (it's a real message).
    expect(panelSendAction({ busy: true, message: "stop", hasAttachments: true })).toBe("queue");
  });
});

describe("sendPanelQueuedMessage", () => {
  it("posts chat.send with delivery=queue and reports queued", async () => {
    const request = vi.fn().mockResolvedValue({ status: "queued", runId: "r1" });
    const res = await sendPanelQueuedMessage({ request } as never, {
      sessionKey: KEY,
      runId: "r1",
      message: "second",
      nodeId: "local",
    });
    expect(res).toEqual({ status: "queued", runId: "r1" });
    expect(request).toHaveBeenCalledWith("chat.send", {
      sessionKey: KEY,
      message: "second",
      deliver: false,
      idempotencyKey: "r1",
      delivery: "queue",
      source: "grid",
      nodeId: "local",
    });
  });
  it("treats a plain ack as started (turn ended meanwhile)", async () => {
    const request = vi.fn().mockResolvedValue({ status: "started" });
    expect((await sendPanelQueuedMessage({ request } as never, { sessionKey: KEY, runId: "r2", message: "x" })).status).toBe(
      "started",
    );
  });
  it("returns errors instead of throwing", async () => {
    const request = vi.fn().mockRejectedValue(new Error("Error: queue full"));
    expect(await sendPanelQueuedMessage({ request } as never, { sessionKey: KEY, runId: "r3", message: "x" })).toEqual({
      status: "error",
      error: "queue full",
      runId: "r3",
    });
  });
});

describe("reducePanelQueueEvent", () => {
  const item = (id: string, message = id) => ({
    id,
    sessionKey: KEY,
    message,
    mode: "queue" as const,
    createdAt: Date.now(),
  });

  it("ignores other sessions", () => {
    expect(reducePanelQueueEvent(KEY, emptyPanelQueue(), { sessionKey: "other", items: [], paused: false })).toBeNull();
  });
  it("replaces confirmed items and keeps unconfirmed echoes", () => {
    const echo = panelQueueEcho(KEY, "e1", "typed");
    const res = reducePanelQueueEvent(KEY, { items: [echo], paused: false }, {
      sessionKey: KEY,
      items: [item("a"), item("b")],
      paused: false,
    })!;
    expect(res.next.items.map((i) => i.id)).toEqual(["a", "b", "e1"]);
    expect(res.dispatched).toBeUndefined();
  });
  it("drops the echo once the gateway knows it", () => {
    const echo = panelQueueEcho(KEY, "a", "typed");
    const res = reducePanelQueueEvent(KEY, { items: [echo], paused: false }, {
      sessionKey: KEY,
      items: [item("a")],
      paused: false,
    })!;
    expect(res.next.items).toHaveLength(1);
    expect(res.next.items[0].pending).toBeUndefined();
  });
  it("surfaces the dispatched head (in-order drain) and the paused flag (stop)", () => {
    const res = reducePanelQueueEvent(KEY, { items: [item("a"), item("b")], paused: false }, {
      sessionKey: KEY,
      items: [item("b")],
      paused: false,
      dispatched: item("a", "first queued"),
    })!;
    expect(res.dispatched?.id).toBe("a");
    expect(res.next.items.map((i) => i.id)).toEqual(["b"]);
    const paused = reducePanelQueueEvent(KEY, res.next, { sessionKey: KEY, items: [item("b")], paused: true })!;
    expect(paused.next.paused).toBe(true);
  });
});

describe("panelQueueAction", () => {
  it("calls chat.queue.<action> with the session key", async () => {
    const request = vi.fn().mockResolvedValue({ sessionKey: KEY, items: [], paused: false });
    expect(await panelQueueAction({ request } as never, KEY, "remove", { id: "x" })).toEqual({ items: [], paused: false });
    expect(request).toHaveBeenCalledWith("chat.queue.remove", { sessionKey: KEY, id: "x" });
  });
});

describe("SerialSendQueue (group chat composer)", () => {
  it("sends messages typed while one is in flight, in order, without dropping", async () => {
    const sent: string[] = [];
    const releases: Array<() => void> = [];
    const counts: number[] = [];
    const q = new SerialSendQueue<string>(
      (m) =>
        new Promise<void>((done) => {
          sent.push(m);
          releases.push(done);
        }),
      (n) => counts.push(n),
    );
    const p1 = q.push("one");
    void q.push("two");
    void q.push("three");
    expect(sent).toEqual(["one"]);
    expect(q.pending).toBe(2);
    expect(q.busy).toBe(true);
    releases.shift()!();
    await vi.waitFor(() => expect(sent).toEqual(["one", "two"]));
    releases.shift()!();
    await vi.waitFor(() => expect(sent).toEqual(["one", "two", "three"]));
    releases.shift()!();
    await p1;
    expect(q.pending).toBe(0);
    expect(q.busy).toBe(false);
    expect(counts.at(-1)).toBe(0);
  });
  it("keeps going after a failed send", async () => {
    const sent: string[] = [];
    const q = new SerialSendQueue<string>(async (m) => {
      sent.push(m);
      if (m === "bad") throw new Error("nope");
    });
    await Promise.all([q.push("bad"), q.push("good")]);
    expect(sent).toEqual(["bad", "good"]);
  });
});

// Source guards: the grid chat panel and group chat must keep their composers
// usable mid-run (the drops listed as path #18 in docs/design/message-queue.md).
describe("composer wiring (path #18)", () => {
  const grid = readFileSync(resolve(here, "../views/masonry-grid.ts"), "utf8");
  const group = readFileSync(resolve(here, "../features/group_chat/group-chat-view.ts"), "utf8");

  it("grid panel: no early return while sending; queues via the gateway; tray rendered", () => {
    expect(grid).not.toMatch(/\|\| this\.sending \|\| !this\.client\) return;/);
    expect(grid).toContain('panelSendAction({ busy: this.sending, message, hasAttachments })');
    expect(grid).toContain("await this.queueSend(");
    expect(grid).toContain('evt.event === "chat.queue"');
    expect(grid).toContain("<ib-chat-queue-tray");
    expect(grid).toContain("data-queue-send");
    // The chat textarea is not disabled while a run streams.
    const textarea = grid.slice(grid.indexOf('class="chat-input"'), grid.indexOf("</textarea>", grid.indexOf('class="chat-input"')));
    expect(textarea).not.toContain("?disabled=${this.sending}");
  });

  it("group chat: an in-flight send no longer drops the next message", () => {
    expect(group).not.toMatch(/!this\.connected \|\| this\.sending\) return;/);
    expect(group).toContain("this.sendQueue.push(");
    expect(group).not.toMatch(/gc-send[^>]*this\.sending/);
  });
});
