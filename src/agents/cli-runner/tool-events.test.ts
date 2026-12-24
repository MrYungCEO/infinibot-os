import { describe, expect, it } from "vitest";

import { CliToolEventBridge } from "./tool-events.js";

type Ev = { runId: string; stream: string; data: Record<string, unknown> };

function bridge() {
  const events: Ev[] = [];
  const b = new CliToolEventBridge("r1", ((e: Ev) => events.push(e)) as never);
  return { b, events, phases: () => events.map((e) => `${e.data.phase}:${e.data.name}`) };
}

describe("CLI tool-call cards", () => {
  it("emits start/result per call, closing on the next call, text and finish", () => {
    const { b, phases, events } = bridge();
    b.sync(["Read"]);
    b.sync(["Read"]); // same list again: nothing new
    b.sync(["Read", "mcp__infinibot__ask_user"]);
    b.textAdvanced();
    b.sync(["Read", "mcp__infinibot__ask_user", "Grep#call_9"]);
    b.finish();
    expect(phases()).toEqual([
      "start:Read",
      "result:Read",
      "start:mcp__infinibot__ask_user",
      "result:mcp__infinibot__ask_user",
      "start:Grep",
      "result:Grep",
    ]);
    expect(events.every((e) => e.stream === "tool" && e.runId === "r1")).toBe(true);
    const ids = events.map((e) => e.data.toolCallId);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(3);
  });

  it("marks the open call failed when the turn fails", () => {
    const { b, events } = bridge();
    b.sync(["Bash"]);
    b.finish(true);
    expect(events.at(-1)?.data).toMatchObject({ phase: "result", isError: true });
    b.finish(true);
    expect(events).toHaveLength(2);
  });
});
