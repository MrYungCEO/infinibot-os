import { describe, expect, it } from "vitest";

import type { AgentEventPayload } from "../../infra/agent-events.js";
import { CliToolEventBridge } from "../../agents/cli-runner/tool-events.js";
import { CliTurnToolCollector } from "./agent-turn.js";

function ev(runId: string, data: Record<string, unknown>): AgentEventPayload {
  return { runId, seq: 1, ts: 1, stream: "tool", data };
}

describe("CliTurnToolCollector (group chat tool cards for CLI brains)", () => {
  it("turns the CLI bridge's tool events for this run into ledger entries", () => {
    const listeners = new Set<(e: AgentEventPayload) => void>();
    const subscribe = (l: (e: AgentEventPayload) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    };
    const collector = new CliTurnToolCollector("run-1", subscribe).start();
    const emitTo = (e: Omit<AgentEventPayload, "seq" | "ts">) =>
      listeners.forEach((l) => l({ ...e, seq: 1, ts: 1 }));
    const bridge = new CliToolEventBridge("run-1", emitTo);
    bridge.sync(["Read", "mcp__infinibot__kanban#2"]);
    bridge.finish(true);
    // Another run's events are ignored.
    new CliToolEventBridge("run-2", emitTo).sync(["Grep"]);
    collector.stop();
    expect(collector.activity()).toEqual([
      { tool: "Read", summary: "Read (via CLI)", ok: true },
      { tool: "mcp__infinibot__kanban", summary: "mcp__infinibot__kanban (via CLI)", ok: false },
    ]);
    expect(listeners.size).toBe(0);
  });

  it("ignores native (non-CLI) tool events and start phases", () => {
    const c = new CliTurnToolCollector("r");
    c.onEvent(ev("r", { phase: "start", name: "exec", meta: "via CLI" }));
    c.onEvent(ev("r", { phase: "result", name: "exec" }));
    c.onEvent({ ...ev("r", { phase: "result", name: "x", meta: "via CLI" }), stream: "assistant" });
    expect(c.activity()).toEqual([]);
  });
});
