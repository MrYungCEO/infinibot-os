import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// app-tool-stream throttles with window.setTimeout; node has the same API.
(globalThis as { window?: unknown }).window ??= globalThis;
import {
  getLiveTurn,
  ingestAgentEvent,
  ingestChatEvent,
  isSessionWorking,
  resetLiveTurnsForTest,
  seedWorkingSessions,
  streamAlreadyPersisted,
  subscribeLiveTurns,
  unpersistedToolMessages,
  workingSessionKeys,
} from "./live-turns";
import { handleChatEvent, switchChatSession, syncLiveTurnFromGateway } from "../controllers/chat";
import { handleAgentEvent, formatToolOutput } from "../app-tool-stream";

const A = "agent:main:webchat-a";
const B = "agent:main:webchat-b";

function delta(sessionKey: string, runId: string, text: string) {
  return { runId, sessionKey, state: "delta", message: { role: "assistant", content: [{ type: "text", text }] } };
}
function tool(sessionKey: string, runId: string, phase: string, id: string, name = "exec", extra: Record<string, unknown> = {}) {
  return { runId, seq: 1, stream: "tool", ts: 1000, sessionKey, data: { phase, toolCallId: id, name, ...extra } };
}

/** The app host shape: ChatState + tool-stream host on one object. */
function makeHost(sessionKey: string, client: unknown = null) {
  return {
    client,
    connected: false,
    sessionKey,
    chatLoading: false,
    chatMessages: [] as unknown[],
    chatThinkingLevel: null,
    chatSending: false,
    chatMessage: "",
    chatAttachments: [],
    chatRunId: null as string | null,
    chatStream: null as string | null,
    chatStreamStartedAt: null as number | null,
    lastError: null,
    toolStreamById: new Map(),
    toolStreamOrder: [] as string[],
    chatToolMessages: [] as Record<string, unknown>[],
    toolStreamSyncTimer: null,
  };
}

/** What app-gateway does for every event: feed the store, then the open chat. */
function deliver(host: ReturnType<typeof makeHost>, evt: { event: string; payload: any }) {
  if (evt.event === "chat") {
    ingestChatEvent(evt.payload);
    handleChatEvent(host as never, evt.payload);
  } else {
    ingestAgentEvent(evt.payload, formatToolOutput);
    handleAgentEvent(host as never, evt.payload);
  }
}

describe("per-session live turn store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetLiveTurnsForTest();
  });
  afterEach(() => vi.useRealTimers());

  it("survives a session switch: back in A the partial turn is on screen and keeps streaming", () => {
    const host = makeHost(A);
    host.chatRunId = "r1"; // A sent a message
    host.chatStream = "";
    deliver(host, { event: "chat", payload: delta(A, "r1", "Checking the repo") });
    deliver(host, { event: "agent", payload: tool(A, "r1", "start", "t1", "exec", { args: { command: "ls" } }) });
    vi.advanceTimersByTime(100);
    expect(host.chatToolMessages).toHaveLength(1);

    switchChatSession(host as never, B);
    expect(host.chatRunId).toBeNull();
    expect(host.chatToolMessages).toHaveLength(0);
    // A keeps running while hidden
    deliver(host, { event: "agent", payload: tool(A, "r1", "result", "t1", "exec", { result: "ok" }) });
    deliver(host, { event: "agent", payload: tool(A, "r1", "start", "t2", "read") });
    deliver(host, { event: "chat", payload: delta(A, "r1", "Checking the repo — found 3 files") });

    switchChatSession(host as never, A);
    expect(host.chatRunId).toBe("r1");
    expect(host.chatStream).toBe("Checking the repo — found 3 files");
    const ids = host.chatToolMessages.map((m) => m.toolCallId);
    expect(ids).toEqual(["t1", "t2"]);
    expect(host.chatToolMessages[0].endedAt).toBeDefined();
    expect(host.chatToolMessages[1].endedAt).toBeUndefined();
    // still streaming live from where it is
    deliver(host, { event: "chat", payload: delta(A, "r1", "Checking the repo — found 3 files, reading") });
    deliver(host, { event: "agent", payload: tool(A, "r1", "result", "t2", "read", { result: "x" }) });
    vi.advanceTimersByTime(100);
    expect(host.chatStream).toContain("reading");
    expect(host.chatToolMessages[1].endedAt).toBeDefined();
  });

  it("accumulates background sessions without touching the open chat", () => {
    const host = makeHost(A);
    deliver(host, { event: "chat", payload: delta(B, "rb", "B is working") });
    deliver(host, { event: "agent", payload: tool(B, "rb", "start", "tb") });
    expect(host.chatStream).toBeNull();
    expect(host.chatRunId).toBeNull();
    const t = getLiveTurn(B)!;
    expect(t.text).toBe("B is working");
    expect(t.tools.map((x) => x.toolCallId)).toEqual(["tb"]);
    // alias-aware: the short key finds it
    expect(getLiveTurn("webchat-b")?.runId).toBe("rb");
  });

  it("drives the working indicator and clears it on final / error / aborted", async () => {
    const seen = vi.fn();
    subscribeLiveTurns(seen);
    ingestChatEvent(delta(A, "r1", "x"));
    ingestAgentEvent({ runId: "r2", sessionKey: B, stream: "lifecycle", data: { phase: "start" } });
    await Promise.resolve();
    expect(seen).toHaveBeenCalled();
    expect(isSessionWorking(A)).toBe(true);
    expect(isSessionWorking(B)).toBe(true);
    expect(workingSessionKeys().sort()).toEqual([A, B]);
    ingestChatEvent({ runId: "r1", sessionKey: A, state: "final" });
    ingestChatEvent({ runId: "r2", sessionKey: B, state: "error" });
    expect(isSessionWorking(A)).toBe(false);
    expect(isSessionWorking(B)).toBe(false);
    // a different run's final does not end the turn
    ingestChatEvent(delta(A, "r3", "y"));
    ingestChatEvent({ runId: "other", sessionKey: A, state: "final" });
    expect(isSessionWorking(A)).toBe(true);
    // after a reload the gateway's list seeds it (incl. accepted-but-silent turns)
    resetLiveTurnsForTest();
    seedWorkingSessions([{ runId: "r9", startedAt: 1, sessionKey: A } as never], [A, B]);
    expect(isSessionWorking(A)).toBe(true);
    expect(isSessionWorking(B)).toBe(true);
  });

  it("re-open after a reload / in a second tab: chat.turn.snapshot paints the partial turn", async () => {
    const client = {
      serverMethods: new Set(["chat.turn.snapshot"]),
      request: vi.fn(async () => ({
        sessionKey: A,
        running: true,
        turn: {
          runId: "r1",
          agentRunId: "r1",
          startedAt: 500,
          updatedAt: 900,
          text: "Half a reply",
          tools: [
            { toolCallId: "t1", name: "exec", startedAt: 600, endedAt: 700 },
            { toolCallId: "t2", name: "web_search", startedAt: 800 },
          ],
        },
      })),
    };
    const host = makeHost(A, client);
    // history page already holds the finished first step of the running turn
    host.chatMessages = [
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "exec", arguments: {} }] },
      { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] },
    ];
    const shown = await syncLiveTurnFromGateway(host as never, host as never);
    expect(shown).toBe(true);
    expect(client.request).toHaveBeenCalledWith("chat.turn.snapshot", { sessionKey: A }, { timeoutMs: 5000 });
    expect(host.chatRunId).toBe("r1");
    expect(host.chatStream).toBe("Half a reply");
    expect(host.chatStreamStartedAt).toBe(500);
    // t1 is already in the transcript → only t2 is live (no duplicate)
    expect(host.chatToolMessages.map((m) => m.toolCallId)).toEqual(["t2"]);
  });

  it("gateway without the method: falls back to the local store, never calls it", async () => {
    const client = { serverMethods: new Set(["chat.history"]), request: vi.fn() };
    ingestChatEvent(delta(A, "r1", "local"));
    const host = makeHost(A, client);
    expect(await syncLiveTurnFromGateway(host as never, host as never)).toBe(true);
    expect(client.request).not.toHaveBeenCalled();
    expect(host.chatStream).toBe("local");
  });

  it("backfill after completion has no duplicates", () => {
    const transcript = [
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "exec" }], _extractedText: null },
      { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }] },
      { role: "assistant", content: [{ type: "text", text: "Done: 3 files." }], _extractedText: "Done: 3 files." },
    ];
    const live = [{ toolCallId: "t1" }, { toolCallId: "t2" }];
    expect(unpersistedToolMessages(transcript, live)).toEqual([{ toolCallId: "t2" }]);
    // the live text equal to a persisted message of the running turn is hidden
    expect(streamAlreadyPersisted(transcript, "Done: 3 files.")).toBe(true);
    expect(streamAlreadyPersisted(transcript, "Done: 3 files. More")).toBe(false);
    // an identical text from an EARLIER turn (before the last user message) doesn't count
    expect(
      streamAlreadyPersisted(
        [{ role: "assistant", content: [{ type: "text", text: "ok" }] }, { role: "user", content: "again" }],
        "ok",
      ),
    ).toBe(false);
    // the final clears the store, so the next open doesn't resurrect the turn
    ingestChatEvent(delta(A, "r1", "Done"));
    ingestChatEvent({ runId: "r1", sessionKey: A, state: "final" });
    const host = makeHost(A);
    switchChatSession(host as never, B);
    switchChatSession(host as never, A);
    expect(host.chatRunId).toBeNull();
    expect(host.chatToolMessages).toEqual([]);
  });

  it("a snapshot taken around a final can't leave a stuck 'working…'", () => {
    ingestChatEvent(delta(A, "r1", "x"));
    ingestChatEvent({ runId: "r1", sessionKey: A, state: "final" });
    seedWorkingSessions([], [A]); // controller not yet deleted server-side
    expect(isSessionWorking(A)).toBe(false);
    // an unconfirmed placeholder expires
    seedWorkingSessions([], [B]);
    expect(isSessionWorking(B)).toBe(true);
    expect(isSessionWorking(B, Date.now() + 60_000)).toBe(false);
  });

  it("finds the errored tail row of a finished turn", async () => {
    const { erroredTailMessage } = await import("./live-turns");
    const ok = [{ role: "user", content: "x" }, { role: "assistant", content: [{ type: "text", text: "fine" }] }];
    expect(erroredTailMessage(ok)).toBeNull();
    const bad = [{ role: "user", content: "x" }, { role: "assistant", content: [], errorMessage: "429 rate limit", provider: "openai" }];
    expect(erroredTailMessage(bad)?.provider).toBe("openai");
    // an old error before the latest user message doesn't count
    expect(erroredTailMessage([...bad, { role: "user", content: "again" }])).toBeNull();
  });

  it("a delta for a turn running before the chat was opened is adopted (tools attach, Stop works)", () => {
    const host = makeHost(A);
    deliver(host, { event: "chat", payload: delta(A, "rx", "hi") });
    expect(host.chatRunId).toBe("rx");
    deliver(host, { event: "agent", payload: tool(A, "rx", "start", "t9") });
    vi.advanceTimersByTime(100);
    expect(host.chatToolMessages.map((m) => m.toolCallId)).toEqual(["t9"]);
  });
});
