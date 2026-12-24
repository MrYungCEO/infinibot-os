import { describe, expect, it } from "vitest";
import type { ChatState } from "./chat";
import {
  applyChatQueueEvent,
  emptyQueueState,
  enqueueChatMessage,
  isChatStopCommand,
  moveId,
} from "./chat-queue";

function chat(reply: unknown, calls: Array<{ method: string; params: any }> = []): ChatState {
  return {
    client: {
      request: async (method: string, params: unknown) => {
        calls.push({ method, params });
        return reply;
      },
      serverMethods: new Set(["chat.queue.list"]),
    } as never,
    connected: true,
    sessionKey: "agent:main:webchat-x",
    chatLoading: false,
    chatMessages: [],
    chatThinkingLevel: null,
    chatSending: false,
    chatMessage: "",
    chatAttachments: [],
    chatRunId: "run-1",
    chatStream: "working…",
    chatStreamStartedAt: 1,
    lastError: null,
  };
}

describe("chat queue client", () => {
  it("queues mid-turn with an optimistic echo and never touches the live run", async () => {
    const calls: Array<{ method: string; params: any }> = [];
    const state = chat({ status: "queued", position: 1 }, calls);
    const echoes: number[] = [];
    const res = await enqueueChatMessage(state, emptyQueueState(), "second", {
      onEcho: (q) => echoes.push(q.items.length),
    });
    expect(echoes).toEqual([1]);
    expect(res.status).toBe("queued");
    expect(res.queue.items).toHaveLength(1);
    expect(res.queue.items[0]).toMatchObject({ message: "second", pending: false });
    expect(calls[0]).toMatchObject({
      method: "chat.send",
      params: { message: "second", delivery: "queue", source: "webchat" },
    });
    expect(state.chatRunId).toBe("run-1"); // still the running turn
    expect(state.chatMessages).toEqual([]); // the bubble appears when it runs
  });

  it("adopts the run when the gateway started it straight away", async () => {
    const state = chat({ status: "started" });
    const res = await enqueueChatMessage(state, emptyQueueState(), "hello");
    expect(res.status).toBe("started");
    expect(res.queue.items).toEqual([]);
    expect(state.chatRunId).toBe(res.status === "started" ? res.runId : "");
    expect(state.chatMessages).toHaveLength(1);
  });

  it("a chat.queue dispatched event starts that item as the live run, in order", () => {
    const state = chat(null);
    state.chatRunId = null;
    const q1 = applyChatQueueEvent(state, emptyQueueState(), {
      sessionKey: state.sessionKey,
      items: [
        { id: "b", sessionKey: state.sessionKey, message: "third", mode: "queue", createdAt: 2 },
      ],
      paused: false,
      dispatched: { id: "a", sessionKey: state.sessionKey, message: "second", mode: "queue", createdAt: 1 },
    });
    expect(q1!.items.map((i) => i.id)).toEqual(["b"]);
    expect(state.chatRunId).toBe("a");
    expect((state.chatMessages[0] as any).content[0].text).toBe("second");
    // Other sessions are ignored.
    expect(applyChatQueueEvent(state, q1!, { sessionKey: "other", items: [], paused: false })).toBeNull();
  });

  it("keeps a recent optimistic echo until the gateway lists it", () => {
    const state = chat(null);
    const pending = {
      id: "p",
      sessionKey: state.sessionKey,
      message: "x",
      mode: "queue" as const,
      createdAt: Date.now(),
      pending: true,
    };
    const next = applyChatQueueEvent(state, { items: [pending], paused: false }, {
      sessionKey: state.sessionKey,
      items: [],
      paused: true,
    });
    expect(next!.items.map((i) => i.id)).toEqual(["p"]);
    expect(next!.paused).toBe(true);
  });

  it("stop words and reorder helper", () => {
    for (const w of ["/stop", "stop", "Esc", "abort", "wait", "exit", "interrupt"]) {
      expect(isChatStopCommand(w)).toBe(true);
    }
    expect(isChatStopCommand("stop the build later")).toBe(false);
    expect(moveId(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveId(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  });
});
