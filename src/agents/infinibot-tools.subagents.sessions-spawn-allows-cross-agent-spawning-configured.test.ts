import { beforeEach, describe, expect, it, vi } from "vitest";

// The registry's post-run review pipeline (verification judge, auto-reviewer,
// run-reviews capture) runs in the background after a fake run ends and can
// log after this file's environment is torn down. It isn't under test here.
vi.mock("./auto-reviewer/index.js", () => ({ autoReview: async () => undefined }));
vi.mock("./run-reviews/index.js", () => ({ captureRunReview: async () => undefined }));
process.env.INFINIBOT_VERIFIED_COMPLETION = "0";
// These cases pin the INLINE launch (the mocked `agent` call answers its own
// run id). The fast-accept path has its own suite: sessions-spawn-fast-accept.test.ts.
process.env.INFINIBOT_SPAWN_FAST_ACCEPT = "0";

const callGatewayMock = vi.fn();
vi.mock("../gateway/call.js", () => ({
  callGateway: (opts: unknown) => callGatewayMock(opts),
}));

let configOverride: ReturnType<(typeof import("../config/config.js"))["loadConfig"]> = {
  session: {
    mainKey: "main",
    scope: "per-sender",
  },
};

vi.mock("../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/config.js")>();
  return {
    ...actual,
    loadConfig: () => configOverride,
    resolveGatewayPort: () => 18789,
  };
});

import "./test-helpers/fast-core-tools.js";
import { createInfiniBotTools } from "./infinibot-tools.js";
import { resetSubagentRegistryForTests } from "./subagent-registry.js";

describe("infinibot-tools: subagents", () => {
  beforeEach(() => {
    configOverride = {
      session: {
        mainKey: "main",
        scope: "per-sender",
      },
    };
  });

  it("sessions_spawn allows cross-agent spawning when configured", async () => {
    resetSubagentRegistryForTests();
    callGatewayMock.mockReset();
    configOverride = {
      session: {
        mainKey: "main",
        scope: "per-sender",
      },
      agents: {
        list: [
          {
            id: "main",
            subagents: {
              allowAgents: ["beta"],
            },
          },
        ],
      },
    };

    let childSessionKey: string | undefined;
    callGatewayMock.mockImplementation(async (opts: unknown) => {
      const request = opts as { method?: string; params?: unknown };
      if (request.method === "agent") {
        const params = request.params as { sessionKey?: string } | undefined;
        childSessionKey = params?.sessionKey;
        return { runId: "run-1", status: "accepted", acceptedAt: 5000 };
      }
      if (request.method === "agent.wait") {
        return { status: "timeout" };
      }
      return {};
    });

    const tool = createInfiniBotTools({
      agentSessionKey: "main",
      agentChannel: "whatsapp",
    }).find((candidate) => candidate.name === "sessions_spawn");
    if (!tool) throw new Error("missing sessions_spawn tool");

    const result = await tool.execute("call7", {
      task: "do thing",
      agentId: "beta",
    });

    expect(result.details).toMatchObject({
      status: "accepted",
      runId: "run-1",
    });
    expect(childSessionKey?.startsWith("agent:beta:subagent:")).toBe(true);
  });
  it("sessions_spawn refuses an archived agent and agents_list leaves it out", async () => {
    resetSubagentRegistryForTests();
    callGatewayMock.mockReset();
    configOverride = {
      session: { mainKey: "main", scope: "per-sender" },
      agents: { list: [{ id: "main" }, { id: "beta" }, { id: "old", archived: true }] },
    } as typeof configOverride;
    const tools = createInfiniBotTools({ agentSessionKey: "main", agentChannel: "whatsapp" });
    const spawn = tools.find((t) => t.name === "sessions_spawn");
    const list = tools.find((t) => t.name === "agents_list");
    if (!spawn || !list) throw new Error("missing tools");
    const refused = await spawn.execute("call-arch", { task: "x", agentId: "old" });
    expect(refused.details).toMatchObject({ status: "forbidden" });
    expect(callGatewayMock).not.toHaveBeenCalled();
    const listed = (await list.execute("call-list", {})).details as {
      agents: Array<{ id: string }>;
    };
    const ids = listed.agents.map((a) => a.id);
    expect(ids).toContain("beta"); // no allowAgents list = any agent
    expect(ids).not.toContain("old");
  });

  it("sessions_spawn allows any agent when allowlist is *", async () => {
    resetSubagentRegistryForTests();
    callGatewayMock.mockReset();
    configOverride = {
      session: {
        mainKey: "main",
        scope: "per-sender",
      },
      agents: {
        list: [
          {
            id: "main",
            subagents: {
              allowAgents: ["*"],
            },
          },
        ],
      },
    };

    let childSessionKey: string | undefined;
    callGatewayMock.mockImplementation(async (opts: unknown) => {
      const request = opts as { method?: string; params?: unknown };
      if (request.method === "agent") {
        const params = request.params as { sessionKey?: string } | undefined;
        childSessionKey = params?.sessionKey;
        return { runId: "run-1", status: "accepted", acceptedAt: 5100 };
      }
      if (request.method === "agent.wait") {
        return { status: "timeout" };
      }
      return {};
    });

    const tool = createInfiniBotTools({
      agentSessionKey: "main",
      agentChannel: "whatsapp",
    }).find((candidate) => candidate.name === "sessions_spawn");
    if (!tool) throw new Error("missing sessions_spawn tool");

    const result = await tool.execute("call8", {
      task: "do thing",
      agentId: "beta",
    });

    expect(result.details).toMatchObject({
      status: "accepted",
      runId: "run-1",
    });
    expect(childSessionKey?.startsWith("agent:beta:subagent:")).toBe(true);
  });
});
