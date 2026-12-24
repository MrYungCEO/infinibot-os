import { describe, expect, it } from "vitest";

import { handleAgentEvent } from "./app-tool-stream";

function host(sessionKey: string) {
  return {
    sessionKey,
    chatRunId: "run-1",
    toolStreamById: new Map(),
    toolStreamOrder: [] as string[],
    chatToolMessages: [] as Record<string, unknown>[],
    toolStreamSyncTimer: null as number | null,
  };
}

const ev = (sessionKey: string, toolCallId = "cli-run-1-1") => ({
  runId: "run-1",
  seq: 1,
  ts: 1,
  stream: "tool",
  sessionKey,
  data: { phase: "start", name: "Read", toolCallId, args: {} },
});

describe("tool cards accept CLI events stamped with the canonical session key", () => {
  it("matches agent:<id>:<rest> to the chat's alias key", () => {
    const h = host("webchat-ab12");
    handleAgentEvent(h as never, ev("agent:main:webchat-ab12") as never);
    expect(h.toolStreamOrder).toEqual(["cli-run-1-1"]);
  });

  it("still drops other chats' events", () => {
    const h = host("webchat-ab12");
    handleAgentEvent(h as never, ev("agent:main:webchat-zz", "x") as never);
    handleAgentEvent(h as never, ev("agent:other:webchat-ab12", "y") as never);
    expect(h.toolStreamOrder).toEqual([]);
  });
});
