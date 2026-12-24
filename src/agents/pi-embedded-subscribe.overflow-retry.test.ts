/**
 * Long local chats (e.g. Ollama Qwen3.8 abliterated): the first attempt
 * overflows the model's window, pi compacts and retries, the retry answers.
 * The chat client must see ONE turn ending with the answer — no "final" or
 * "error" for the failed attempt (that made the UI flash "This conversation is
 * too long…" right before the real reply).
 */
import { describe, expect, it, vi } from "vitest";

import { createAgentEventHandler, createChatRunState } from "../gateway/server-chat.js";
import { hasTerminalLifecycle, onAgentEvent } from "../infra/agent-events.js";
import { emitDeferredLifecycleEnd } from "./pi-embedded-runner/run.js";
import { subscribeEmbeddedPiSession } from "./pi-embedded-subscribe.js";

type Listener = (evt: unknown) => void;

function setup(runId: string) {
  let listener: Listener | undefined;
  const session = {
    subscribe: (fn: Listener) => {
      listener = fn;
      return () => {};
    },
  } as unknown as Parameters<typeof subscribeEmbeddedPiSession>[0]["session"];
  const onAgentEventSpy = vi.fn();
  const subscription = subscribeEmbeddedPiSession({
    session,
    runId,
    onAgentEvent: onAgentEventSpy,
  });

  // The gateway's real chat mapping, fed from the real agent event bus.
  const broadcast = vi.fn();
  const chatRunState = createChatRunState();
  chatRunState.registry.add(runId, {
    sessionKey: "agent:main:main",
    clientRunId: `client-${runId}`,
  });
  const handler = createAgentEventHandler({
    broadcast,
    nodeSendToSession: vi.fn(),
    agentRunSeq: new Map(),
    chatRunState,
    resolveSessionKeyForRun: () => "agent:main:main",
    clearAgentRunContext: vi.fn(),
  });
  const stop = onAgentEvent((evt) => {
    if (evt.runId === runId) handler(evt);
  });
  const emit = (evt: unknown) => listener?.(evt);
  const chatEvents = () =>
    broadcast.mock.calls
      .filter(([event]) => event === "chat")
      .map(
        ([, p]) =>
          p as {
            state: string;
            errorMessage?: string;
            message?: { content?: Array<{ text?: string }> };
          },
      );
  return { subscription, emit, chatEvents, stop, onAgentEventSpy };
}

const overflowError = {
  role: "assistant",
  content: [],
  stopReason: "error",
  errorMessage: "400 prompt is too long: 61234 tokens > 49152 maximum context length",
  provider: "ollama",
  model: "huihui_ai/Qwen3.8-abliterated:latest",
  timestamp: 1,
};
const reply = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  provider: "ollama",
  model: "huihui_ai/Qwen3.8-abliterated:latest",
  timestamp: 2,
});

describe("context overflow → compact → retry", () => {
  it("sends no chat final/error for the overflowed attempt, only the retry's answer", async () => {
    const t = setup("run-overflow-ok");
    // Attempt 1 overflows.
    t.emit({ type: "agent_start" });
    t.emit({ type: "message_start", message: overflowError });
    t.emit({ type: "message_end", message: overflowError });
    t.emit({ type: "agent_end", messages: [overflowError] });
    expect(t.chatEvents()).toEqual([]);
    expect(hasTerminalLifecycle("run-overflow-ok")).toBe(false);

    // pi compacts and retries the turn.
    t.emit({ type: "auto_compaction_start", reason: "overflow" });
    t.emit({ type: "auto_compaction_end", willRetry: true });
    expect(t.chatEvents()).toEqual([]);

    t.emit({ type: "agent_start" });
    const answer = reply("Here is the real answer.");
    t.emit({ type: "message_start", message: { ...answer, content: [] } });
    t.emit({
      type: "message_update",
      message: answer,
      assistantMessageEvent: { type: "text_delta", delta: "Here is the real answer." },
    });
    t.emit({ type: "message_end", message: answer });
    t.emit({ type: "agent_end", messages: [answer] });

    const chat = t.chatEvents();
    expect(chat.some((p) => p.state === "error")).toBe(false);
    const finals = chat.filter((p) => p.state === "final");
    expect(finals).toHaveLength(1);
    expect(finals[0]?.message?.content?.[0]?.text).toBe("Here is the real answer.");
    expect(t.subscription.hasDeferredLifecycleEnd()).toBe(false);
    // The runner's safety net has nothing left to emit.
    expect(emitDeferredLifecycleEnd("run-overflow-ok")).toBe(false);
    // Callbacks (typing, reply pipeline) saw exactly one lifecycle end too.
    const ends = t.onAgentEventSpy.mock.calls.filter(
      ([e]) => e.stream === "lifecycle" && e.data?.phase === "end",
    );
    expect(ends).toHaveLength(1);
    t.stop();
  });

  it("ends the turn once when no retry happens (the runner emits the held-back end)", () => {
    const t = setup("run-overflow-fail");
    t.emit({ type: "agent_start" });
    t.emit({ type: "message_end", message: overflowError });
    t.emit({ type: "agent_end", messages: [overflowError] });
    expect(t.chatEvents()).toEqual([]);
    expect(t.subscription.hasDeferredLifecycleEnd()).toBe(true);

    // Run returns (compaction failed / retry failed): the turn must still end.
    expect(emitDeferredLifecycleEnd("run-overflow-fail")).toBe(true);
    const chat = t.chatEvents();
    expect(chat.filter((p) => p.state === "final")).toHaveLength(1);
    // And only once.
    expect(emitDeferredLifecycleEnd("run-overflow-fail")).toBe(false);
    t.stop();
  });

  it("does not hold back the end for ordinary errors or compaction failures", () => {
    for (const [runId, errorMessage] of [
      ["run-auth", "401 invalid api key"],
      ["run-cfail", "Context overflow: auto-compaction failed"],
    ] as const) {
      const t = setup(runId);
      const msg = { ...overflowError, errorMessage };
      t.emit({ type: "agent_start" });
      t.emit({ type: "message_end", message: msg });
      t.emit({ type: "agent_end", messages: [msg] });
      expect(t.chatEvents().filter((p) => p.state === "final")).toHaveLength(1);
      expect(t.subscription.hasDeferredLifecycleEnd()).toBe(false);
      t.stop();
    }
  });

  it("recognizes Ollama's disguised overflow and pi's provider patterns", () => {
    for (const [runId, errorMessage] of [
      ["run-ollama", "500 no user query found in messages"],
      ["run-llamacpp", "the request exceeds the available context size"],
    ] as const) {
      const t = setup(runId);
      const msg = { ...overflowError, errorMessage };
      t.emit({ type: "agent_start" });
      t.emit({ type: "message_end", message: msg });
      t.emit({ type: "agent_end", messages: [msg] });
      expect(t.chatEvents()).toEqual([]);
      expect(t.subscription.hasDeferredLifecycleEnd()).toBe(true);
      t.stop();
    }
  });
});
