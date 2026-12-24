/**
 * claude_coder detach = FAST ACCEPT: the tool answers `accepted` + runId while
 * the slow launch (here: the disk guard holding the spawn) is still pending;
 * a later refusal settles the run as failed (subagents_wait shows why); a retry
 * with the same requestId never starts a second launch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  diskCalls: 0,
  releaseDisk: [] as Array<(v: unknown) => void>,
  kanbanCreates: 0,
}));

vi.mock("../coder-install/readiness.js", async (orig) => {
  const real = await orig<typeof import("../coder-install/readiness.js")>();
  return {
    ...real,
    chooseCoderLaunch: vi.fn(() => ({ kind: "cli", primary: "claude-code", checked: [] })),
  };
});
vi.mock("../../infra/disk/disk-guard.js", () => ({
  // Below the floor: the real guard waits up to 30 min. Hold until released.
  admitDiskSpawn: (deps: { onQueued?: (s: Record<string, unknown>) => void }) => {
    h.diskCalls += 1;
    deps.onQueued?.({
      state: "waiting",
      position: 1,
      freeBytes: 9e9,
      needBytes: 15e9,
      message: "Waiting for disk space, position 1",
    });
    return new Promise((resolve) => h.releaseDisk.push(resolve));
  },
  diskQueueReporter:
    (onUpdate?: (p: unknown) => void) => (s: { message: string } & Record<string, unknown>) =>
      onUpdate?.({
        content: [{ type: "text", text: s.message }],
        details: { status: "waiting_for_disk", ...s },
      }),
}));
vi.mock("../memory-admission.js", () => ({
  admitAgentSpawn: async () => null,
  toolQueueReporter: () => undefined,
}));
vi.mock("../agent-concurrency-gate.js", () => ({ gateAgentSpawn: async () => null }));
vi.mock("./kanban-tool.js", () => ({
  findOrCreateProject: async () => null,
  mcpAppendTaskNote: async () => undefined,
  mcpCreateTask: async () => {
    h.kanbanCreates += 1;
    return { id: "task-1" };
  },
}));

import { createClaudeCoderTool } from "./claude-coder-tool.js";
import { createSubagentsWaitTool } from "./verification-tools.js";
import { resetPendingSpawnsForTest } from "../spawn-accept.js";
import { resetVerificationStoreForTests } from "../../verification/store.js";

function details(result: unknown): Record<string, unknown> {
  const r = result as { details?: Record<string, unknown>; content?: Array<{ text?: string }> };
  return r.details ?? JSON.parse(r.content?.[0]?.text ?? "{}");
}

beforeEach(() => {
  h.diskCalls = 0;
  h.releaseDisk.length = 0;
  h.kanbanCreates = 0;
  resetPendingSpawnsForTest();
  resetVerificationStoreForTests();
});

describe("claude_coder fast accept", () => {
  it("returns accepted at once while the launch waits; a later refusal settles the run failed", async () => {
    const tool = createClaudeCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
    const t0 = Date.now();
    const out = details(
      await tool.execute("call-1", { task: "probe task", label: "probe", mode: "detach" }),
    );
    const acceptMs = Date.now() - t0;
    expect(out).toMatchObject({ status: "accepted", mode: "detach", phase: "launching" });
    expect(typeof out.runId).toBe("string");
    expect(acceptMs).toBeLessThan(3000);
    const runId = out.runId as string;

    // The launch is parked at the disk guard; subagents_wait shows it.
    await vi.waitFor(() => expect(h.diskCalls).toBe(1));
    const wait = createSubagentsWaitTool();
    const pending = details(await wait.execute("w1", { runIds: [runId], timeoutSec: 0 }));
    expect(pending.unknown).toEqual([]);
    expect(pending.pending).toEqual([
      expect.objectContaining({ runId, state: "waiting_for_disk" }),
    ]);
    expect(h.kanbanCreates).toBe(0);

    // The guard gives up → the run is failed with the guard's reason.
    h.releaseDisk[0]({
      code: "disk_full",
      message: "Not starting the coder run: only 9 GB of disk space is free (the floor is 15 GB)",
      freeBytes: 9e9,
      needBytes: 15e9,
    });
    const done = details(await wait.execute("w2", { runIds: [runId], timeoutSec: 5 }));
    expect(done.timedOut).toBe(false);
    expect(done.done).toEqual([
      expect.objectContaining({
        runId,
        state: "failed",
        verdict: "FAILED",
        reasons: [expect.stringContaining("only 9 GB of disk space is free")],
      }),
    ]);
  });

  it("is idempotent: the same requestId returns the first runId and launches once", async () => {
    const tool = createClaudeCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
    const args = { task: "probe task 2", label: "probe 2", mode: "detach", requestId: "rq-42" };
    const a = details(await tool.execute("call-a", args));
    const b = details(await tool.execute("call-b", { ...args }));
    expect(a.status).toBe("accepted");
    expect(b).toMatchObject({ status: "accepted", deduplicated: true, runId: a.runId });
    await vi.waitFor(() => expect(h.diskCalls).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(h.diskCalls).toBe(1);
  });

  it("a retry without requestId (same label+task, same session) is deduplicated too", async () => {
    const tool = createClaudeCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
    const args = { task: "probe task 3", label: "probe 3", mode: "detach" };
    const a = details(await tool.execute("call-a", args));
    const b = details(await tool.execute("call-b", args));
    expect(b.runId).toBe(a.runId);
    // A different task is a new run.
    const c = details(await tool.execute("call-c", { ...args, task: "probe task 4" }));
    expect(c.runId).not.toBe(a.runId);
  });

  it("INFINIBOT_SPAWN_FAST_ACCEPT=0 keeps the old inline launch", async () => {
    process.env.INFINIBOT_SPAWN_FAST_ACCEPT = "0";
    try {
      const tool = createClaudeCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
      const p = tool.execute("call-x", { task: "inline", label: "inline", mode: "detach" });
      let settled = false;
      void p.then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(h.diskCalls).toBe(1));
      await new Promise((r) => setTimeout(r, 30));
      expect(settled).toBe(false); // blocked on the disk guard, as before
      h.releaseDisk[0]({ code: "disk_full", message: "no disk", freeBytes: 0, needBytes: 1 });
      expect(details(await p).status).toBe("error");
    } finally {
      delete process.env.INFINIBOT_SPAWN_FAST_ACCEPT;
    }
  });
});
