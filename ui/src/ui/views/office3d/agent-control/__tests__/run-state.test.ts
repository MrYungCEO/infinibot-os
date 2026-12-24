import { describe, expect, it } from "vitest";
import type { OfficeAgentData } from "../../agent-binding";
import { elapsed, initialState, markRunEnded, nextState, verdictFromDetail } from "../run-state";

const skin = { agentId: "x", bodyColor: "#333", outfit: "suit" as const };
const runAgent: OfficeAgentData = {
  id: "agent:main:subagent:abc",
  name: "Coder",
  status: "working",
  task: "Fix login",
  skin,
  sessionKey: "agent:main:subagent:abc",
  run: { sessionKey: "agent:main:subagent:abc", agentId: "main", label: "Coder", status: "working", runId: "run-1" },
  contractor: true,
};
const pinned: OfficeAgentData = { id: "ops", name: "Ops", status: "idle", skin, sessionKey: "agent:ops:main" };

describe("agent left while the modal is open", () => {
  it("starts live and stays live while the agent is present", () => {
    const s = initialState(runAgent, 1);
    expect(s.presence).toBe("live");
    const n = nextState(s, { ...runAgent, task: "Run tests" }, 2);
    expect(n.presence).toBe("live");
    expect(n.snapshot.task).toBe("Run tests");
  });
  it("a run that leaves the office becomes 'finished' and KEEPS its snapshot (name, task, session)", () => {
    const n = nextState(initialState(runAgent, 1), undefined, 5);
    expect(n.presence).toBe("finished");
    expect(n.snapshot.name).toBe("Coder");
    expect(n.snapshot.task).toBe("Fix login");
    expect(n.snapshot.sessionKey).toBe("agent:main:subagent:abc");
    expect(n.lastSeenAt).toBe(1);
    // and further ticks without the agent don't change anything
    expect(nextState(n, undefined, 9)).toBe(n);
  });
  it("a run that reports a terminal status is finished with a verdict even before it leaves", () => {
    const n = nextState(initialState(runAgent, 1), { ...runAgent, run: { ...runAgent.run!, status: "failed" } }, 2);
    expect(n.presence).toBe("finished");
    expect(n.verdict).toBe("Failed");
  });
  it("a pinned agent that leaves is 'gone' (unpinned), not finished", () => {
    expect(nextState(initialState(pinned, 1), undefined, 2).presence).toBe("gone");
  });
  it("comes back live when the agent re-appears", () => {
    const gone = nextState(initialState(pinned, 1), undefined, 2);
    expect(nextState(gone, pinned, 3).presence).toBe("live");
  });
  it("reads the verdict from subagents.detail", () => {
    expect(verdictFromDetail({ run: { outcome: { status: "completed" }, endedAt: 5 } })).toBe("Completed");
    expect(verdictFromDetail({ run: { outcome: { status: "completed" }, verification: { verdict: "verified" } } })).toBe("Completed · VERIFIED");
    expect(verdictFromDetail({ run: { outcome: { status: "failed", error: "boom" } } })).toBe("Failed — boom");
    expect(verdictFromDetail(null)).toBeUndefined();
  });
  it("formats elapsed time", () => {
    expect(elapsed(undefined, 10)).toBe("—");
    expect(elapsed(0 + 1, 45_001)).toBe("45s");
    expect(elapsed(1, 1 + 192_000)).toBe("3m 12s");
    expect(elapsed(1, 1 + 3_900_000)).toBe("1h 5m");
  });
});

describe("gateway-confirmed run end beats a stale live model", () => {
  it("stays finished while the office still shows the ended run as working", () => {
    const ended = markRunEnded(initialState(runAgent, 1), "Stopped");
    expect(ended.presence).toBe("finished");
    expect(ended.verdict).toBe("Stopped");
    const n = nextState(ended, { ...runAgent, task: "stale" }, 2, "run-1");
    expect(n.presence).toBe("finished");
    expect(n.verdict).toBe("Stopped");
  });
  it("a NEW run on the same desk is live again", () => {
    const ended = markRunEnded(initialState(runAgent, 1), "Stopped");
    const fresh = { ...runAgent, run: { ...runAgent.run!, runId: "run-2" } };
    expect(nextState(ended, fresh, 3, "run-1").presence).toBe("live");
  });
});
