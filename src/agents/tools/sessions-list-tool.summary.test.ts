import { describe, expect, it } from "vitest";
import type { SubagentRunRecord } from "../subagent-registry.js";
import { summarizeSessionWork } from "./sessions-list-tool.js";

const run = {
  runId: "coder-voice-stt-0gg5",
  childSessionKey: "agent:main:subagent:abc",
  requesterSessionKey: "agent:main:mcp-1",
  requesterDisplayKey: "mcp-1",
  task: "Fix the voice chat:\n  STT never transcribes",
  cleanup: "keep",
  label: "Voice STT",
  createdAt: 1,
  startedAt: 2,
} as SubagentRunRecord;

describe("sessions_list work summary", () => {
  it("attaches the hosted sub-agent run's label/task/live state", () => {
    const out = summarizeSessionWork(
      "agent:main:subagent:abc",
      { derivedTitle: "Voice STT fix" },
      (k) => (k === run.childSessionKey ? run : undefined),
    );
    expect(out).toEqual({
      title: "Voice STT fix",
      runId: "coder-voice-stt-0gg5",
      runLabel: "Voice STT",
      task: "Fix the voice chat: STT never transcribes",
      runLive: true,
    });
  });

  it("falls back to the derived title for plain chat sessions", () => {
    expect(
      summarizeSessionWork("agent:main:main", { derivedTitle: "Kanban cleanup" }, () => undefined),
    ).toEqual({
      title: "Kanban cleanup",
    });
    expect(summarizeSessionWork("agent:main:x", {}, () => undefined)).toEqual({});
  });
});
