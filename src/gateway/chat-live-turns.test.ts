import { beforeEach, describe, expect, it } from "vitest";
import {
  LIVE_TURN_STALE_MS,
  getLiveTurn,
  listLiveTurns,
  noteLiveTurnEvent,
  resetLiveTurnsForTest,
} from "./chat-live-turns.js";
import { chatTurnHandlers } from "./server-methods/chat-turn.js";

const base = { sessionKey: "agent:main:webchat-a", runId: "client-1", agentRunId: "run-1" };

describe("chat live turns", () => {
  beforeEach(() => resetLiveTurnsForTest());

  it("tracks text and tools of the running turn, clears on lifecycle end", () => {
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 1000, data: { phase: "start" } });
    noteLiveTurnEvent({ ...base, stream: "assistant", ts: 1100, data: { text: "Looking" } });
    noteLiveTurnEvent({
      ...base,
      stream: "tool",
      ts: 1200,
      data: { phase: "start", name: "exec", toolCallId: "t1" },
    });
    noteLiveTurnEvent({
      ...base,
      stream: "tool_status",
      ts: 1300,
      data: { phase: "result", name: "exec", toolCallId: "t1", isError: false },
    });
    noteLiveTurnEvent({
      ...base,
      stream: "tool",
      ts: 1400,
      data: { phase: "start", name: "read", toolCallId: "t2" },
    });
    noteLiveTurnEvent({
      ...base,
      stream: "assistant",
      ts: 1500,
      data: { text: "Looking into it" },
    });
    const turn = getLiveTurn("agent:main:webchat-a", 2000);
    expect(turn).toMatchObject({
      runId: "client-1",
      agentRunId: "run-1",
      startedAt: 1000,
      text: "Looking into it",
    });
    expect(turn?.tools).toEqual([
      { toolCallId: "t1", name: "exec", startedAt: 1200, endedAt: 1300 },
      { toolCallId: "t2", name: "read", startedAt: 1400 },
    ]);
    // alias: the short key finds the canonical entry
    expect(getLiveTurn("webchat-a", 2000)?.runId).toBe("client-1");
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 1600, data: { phase: "end" } });
    expect(getLiveTurn("agent:main:webchat-a", 2000)).toBeNull();
  });

  it("a new run replaces the previous one and an old run's end does not clear it", () => {
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 1, data: { phase: "start" } });
    noteLiveTurnEvent({
      ...base,
      runId: "client-2",
      agentRunId: "run-2",
      stream: "lifecycle",
      ts: 2,
      data: { phase: "start" },
    });
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 3, data: { phase: "end" } });
    expect(getLiveTurn(base.sessionKey, 10)?.runId).toBe("client-2");
  });

  it("a controller of a turn that already ended is not 'running' (final → dispatch settles)", async () => {
    const { turnEndedSince } = await import("./chat-live-turns.js");
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 100, data: { phase: "start" } });
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 200, data: { phase: "end" } });
    expect(turnEndedSince("webchat-a", 100)).toBe(true); // that turn's controller
    expect(turnEndedSince("webchat-a", 300)).toBe(false); // a newer queued turn
    const chatAbortControllers = new Map([
      [
        "old",
        {
          controller: new AbortController(),
          sessionId: "s",
          sessionKey: base.sessionKey,
          startedAtMs: 100,
          expiresAtMs: 9e15,
        },
      ],
    ]);
    const res = await new Promise<any>(
      (resolve) =>
        void chatTurnHandlers["chat.turn.snapshot"]({
          params: {},
          respond: (_ok: boolean, payload: unknown) => resolve(payload),
          context: { chatAbortControllers },
        } as never),
    );
    expect(res.running).toEqual([]);
  });

  it("drops stale entries", () => {
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: 0, data: { phase: "start" } });
    expect(listLiveTurns(LIVE_TURN_STALE_MS + 1)).toEqual([]);
  });

  it("chat.turn.snapshot answers per session and for all sessions", async () => {
    noteLiveTurnEvent({ ...base, stream: "lifecycle", ts: Date.now(), data: { phase: "start" } });
    const chatAbortControllers = new Map([
      [
        "q",
        {
          controller: new AbortController(),
          sessionId: "s",
          sessionKey: "agent:main:webchat-b",
          startedAtMs: 5,
          expiresAtMs: 9e15,
        },
      ],
    ]);
    const call = (params: unknown) =>
      new Promise<{ ok: boolean; payload: any }>(
        (resolve) =>
          void chatTurnHandlers["chat.turn.snapshot"]({
            params,
            respond: (ok: boolean, payload: unknown) => resolve({ ok, payload }),
            context: { chatAbortControllers },
          } as never),
      );
    const one = await call({ sessionKey: "agent:main:webchat-a" });
    expect(one.ok).toBe(true);
    expect(one.payload.running).toBe(true);
    expect(one.payload.turn.runId).toBe("client-1");
    const queued = await call({ sessionKey: "webchat-b" });
    expect(queued.payload).toMatchObject({ running: true, turn: null, startedAt: 5 });
    const idle = await call({ sessionKey: "agent:main:webchat-z" });
    expect(idle.payload).toMatchObject({ running: false, turn: null });
    const all = await call({});
    expect(all.payload.running.sort()).toEqual(["agent:main:webchat-a", "agent:main:webchat-b"]);
    const bad = await call({ sessionKey: 5 });
    expect(bad.ok).toBe(false);
  });
});

describe("agent event handler feeds the live turn registry", () => {
  beforeEach(() => resetLiveTurnsForTest());

  it("records tools for non-verbose sessions and clears on end", async () => {
    const { createAgentEventHandler, createChatRunState } = await import("./server-chat.js");
    const chatRunState = createChatRunState();
    chatRunState.registry.add("run-x", {
      sessionKey: "agent:main:webchat-h",
      clientRunId: "client-x",
    });
    const handler = createAgentEventHandler({
      broadcast: () => {},
      nodeSendToSession: () => {},
      agentRunSeq: new Map(),
      chatRunState,
      resolveSessionKeyForRun: () => undefined,
      clearAgentRunContext: () => {},
    });
    handler({
      runId: "run-x",
      seq: 1,
      stream: "lifecycle",
      ts: Date.now(),
      data: { phase: "start" },
    } as never);
    handler({
      runId: "run-x",
      seq: 2,
      stream: "tool",
      ts: Date.now(),
      data: { phase: "start", name: "exec", toolCallId: "tc" },
    } as never);
    handler({
      runId: "run-x",
      seq: 3,
      stream: "assistant",
      ts: Date.now(),
      data: { text: "half" },
    } as never);
    const turn = getLiveTurn("agent:main:webchat-h");
    expect(turn?.runId).toBe("client-x");
    expect(turn?.text).toBe("half");
    expect(turn?.tools.map((t) => t.toolCallId)).toEqual(["tc"]);
    handler({
      runId: "run-x",
      seq: 4,
      stream: "lifecycle",
      ts: Date.now(),
      data: { phase: "end" },
    } as never);
    expect(getLiveTurn("agent:main:webchat-h")).toBeNull();
  });
});
