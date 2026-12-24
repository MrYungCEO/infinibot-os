/**
 * sessions_spawn FAST ACCEPT: the run id (= the `agent` idempotency key, as the
 * gateway does) is returned before the slow self-calls (sessions.patch, agent)
 * finish; a failed `agent` self-call settles the run as failed; a retry with
 * the same requestId does not launch twice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auto-reviewer/index.js", () => ({ autoReview: async () => undefined }));
vi.mock("./run-reviews/index.js", () => ({ captureRunReview: async () => undefined }));
process.env.INFINIBOT_VERIFIED_COMPLETION = "0";

const callGatewayMock = vi.fn();
vi.mock("../gateway/call.js", () => ({
  callGateway: (opts: unknown) => callGatewayMock(opts),
}));
vi.mock("../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => ({ session: { mainKey: "main", scope: "per-sender" } }),
    resolveGatewayPort: () => 18789,
  };
});

import "./test-helpers/fast-core-tools.js";
import { createInfiniBotTools } from "./infinibot-tools.js";
import { resetSubagentRegistryForTests, getSubagentRun } from "./subagent-registry.js";
import { getPendingSpawn, resetPendingSpawnsForTest } from "./spawn-accept.js";
import { createSubagentsWaitTool } from "./tools/verification-tools.js";
import { resetVerificationStoreForTests } from "../verification/store.js";

function spawnTool() {
  const tool = createInfiniBotTools({
    agentSessionKey: "main",
    agentChannel: "whatsapp",
  }).find((candidate) => candidate.name === "sessions_spawn");
  if (!tool) throw new Error("missing sessions_spawn tool");
  return tool;
}

function details(result: unknown): Record<string, unknown> {
  const r = result as { details?: Record<string, unknown> };
  return r.details ?? {};
}

describe("sessions_spawn fast accept", () => {
  beforeEach(() => {
    resetSubagentRegistryForTests();
    resetPendingSpawnsForTest();
    resetVerificationStoreForTests();
    callGatewayMock.mockReset();
  });

  it("returns the run id before the agent self-call answers, then registers the run", async () => {
    let releaseAgent: (() => void) | null = null;
    callGatewayMock.mockImplementation(async (opts: unknown) => {
      const req = opts as { method?: string; params?: { idempotencyKey?: string } };
      if (req.method === "agent") {
        // A slow self-call (WS handshake under load).
        await new Promise<void>((r) => {
          releaseAgent = r;
        });
        return { runId: req.params?.idempotencyKey, status: "accepted" };
      }
      if (req.method === "agent.wait") return { status: "timeout" };
      return {};
    });

    const out = details(await spawnTool().execute("call-1", { task: "do thing", label: "t1" }));
    expect(out).toMatchObject({ status: "accepted", phase: "launching" });
    const runId = out.runId as string;
    expect(getSubagentRun(runId)).toBeUndefined(); // still launching
    expect(getPendingSpawn(runId)?.phase).toBe("launching");
    await vi.waitFor(() => expect(releaseAgent).not.toBeNull());
    const agentCall = callGatewayMock.mock.calls
      .map((c) => c[0] as { method?: string; params?: { idempotencyKey?: string } })
      .find((c) => c.method === "agent");
    expect(agentCall?.params?.idempotencyKey).toBe(runId);

    releaseAgent!();
    await vi.waitFor(() => expect(getSubagentRun(runId)).toBeDefined());
    expect(getPendingSpawn(runId)?.phase).toBe("launched");
  });

  it("a failed agent self-call settles the run as failed with the reason", async () => {
    callGatewayMock.mockImplementation(async (opts: unknown) => {
      const req = opts as { method?: string };
      if (req.method === "agent") {
        throw new Error("gateway closed (1006 abnormal closure (no close frame))");
      }
      return {};
    });
    const out = details(await spawnTool().execute("call-2", { task: "do thing 2", label: "t2" }));
    expect(out.status).toBe("accepted");
    const runId = out.runId as string;
    const wait = details(
      await createSubagentsWaitTool().execute("w", { runIds: [runId], timeoutSec: 5 }),
    );
    expect(wait.done).toEqual([
      expect.objectContaining({
        runId,
        state: "failed",
        reasons: [expect.stringContaining("gateway closed (1006")],
      }),
    ]);
  });

  it("is idempotent on requestId", async () => {
    let agentCalls = 0;
    callGatewayMock.mockImplementation(async (opts: unknown) => {
      const req = opts as { method?: string; params?: { idempotencyKey?: string } };
      if (req.method === "agent") {
        agentCalls += 1;
        return { runId: req.params?.idempotencyKey, status: "accepted" };
      }
      if (req.method === "agent.wait") return { status: "timeout" };
      return {};
    });
    const tool = spawnTool();
    const a = details(await tool.execute("a", { task: "same", label: "x", requestId: "r-1" }));
    const b = details(await tool.execute("b", { task: "same", label: "x", requestId: "r-1" }));
    expect(b).toMatchObject({ status: "accepted", deduplicated: true, runId: a.runId });
    await vi.waitFor(() => expect(getSubagentRun(a.runId as string)).toBeDefined());
    expect(agentCalls).toBe(1);
  });
});
