import { describe, expect, it } from "vitest";

import { editDiff, formatElapsed, liveStatusLine, toolTarget, toolVerb, turnToolCount } from "./live-activity";
import type { LiveTurn } from "./live-turns";

describe("live activity", () => {
  it("formats elapsed time", () => {
    expect(formatElapsed(4000)).toBe("4s");
    expect(formatElapsed(100_000)).toBe("1m 40s");
  });

  it("names the target of a call", () => {
    expect(toolTarget("edit", { path: "/home/u/proj/src/car.js" })).toBe("src/car.js");
    expect(toolTarget("exec", { command: "npm   run build" })).toBe("npm run build");
    expect(toolTarget("preview_highlight", { selector: "#cube" })).toBe("#cube");
  });

  it("builds the status line from the running tool", () => {
    const turn: LiveTurn = {
      sessionKey: "k", runId: "r", agentRunIds: [], text: "", startedAt: 0, updatedAt: 0,
      tools: [
        { toolCallId: "a", name: "read", startedAt: 0, endedAt: 1 },
        { toolCallId: "b", name: "edit", args: { path: "src/car.js" }, startedAt: 2 },
      ],
    };
    expect(liveStatusLine(turn, 12, 100_000)).toBe("Editing src/car.js · 12 tool calls · 1m 40s");
    expect(toolVerb("edit", true)).toBe("Edited");
  });

  it("shows Thinking before any tool", () => {
    expect(liveStatusLine({ sessionKey: "k", runId: "r", agentRunIds: [], text: "", startedAt: 0, updatedAt: 0, tools: [] }, 0, 5000)).toBe("Thinking · 5s");
  });

  it("uses the send time and the runtime notice before any live event", () => {
    expect(liveStatusLine(undefined, 0, 70_000, { startedAt: 10_000, notice: "Waiting for 1 active run" })).toBe("Waiting for 1 active run · 1m 00s");
  });

  it("diffs an edit down to the changed lines", () => {
    const d = editDiff("edit", { oldText: "a\nb\nc", newText: "a\nB\nc" })!;
    expect(d.filter((l) => l.kind === "del").map((l) => l.text)).toEqual(["b"]);
    expect(d.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["B"]);
    expect(editDiff("write", { path: "x", content: "one\ntwo" })!.every((l) => l.kind === "add")).toBe(true);
    expect(editDiff("read", { path: "x" })).toBeNull();
  });

  it("counts persisted + live tool calls of the current turn once", () => {
    const messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: {} }] },
      { role: "toolResult", toolCallId: "t1", content: "x" },
    ];
    const live = [
      { toolCallId: "t1", name: "read", startedAt: 0 },
      { toolCallId: "t2", name: "edit", startedAt: 1 },
    ];
    expect(turnToolCount(messages, live)).toBe(2);
  });
});
