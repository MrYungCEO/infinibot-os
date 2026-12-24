/**
 * claude_coder / codex_coder with no usable coding CLI: the task runs on the
 * embedded agent (sessions_spawn), the result says fallback:"embedded", and a
 * "Connect Claude Code / Codex" card is posted into the requester chat.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  choice: { kind: "embedded" } as Record<string, unknown>,
  historyError: false,
  spawnCalls: [] as Array<{ opts: unknown; args: Record<string, unknown> }>,
  offers: [] as Array<Record<string, unknown>>,
  gatewayCalls: [] as Array<{ method: string; params: Record<string, unknown> }>,
}));

vi.mock("../coder-install/readiness.js", async (orig) => {
  const real = await orig<typeof import("../coder-install/readiness.js")>();
  return { ...real, chooseCoderLaunch: vi.fn(() => h.choice) };
});
vi.mock("./sessions-spawn-tool.js", () => ({
  createSessionsSpawnTool: (opts: unknown) => ({
    name: "sessions_spawn",
    execute: async (_id: string, args: Record<string, unknown>) => {
      h.spawnCalls.push({ opts, args });
      const details = {
        status: "accepted",
        runId: "run-embedded-1",
        childSessionKey: "agent:main:subagent:abc",
      };
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
  }),
}));
vi.mock("../../setup-offers/registry.js", () => ({
  createSetupOffer: (input: Record<string, unknown>) => {
    h.offers.push(input);
    return { id: "offer-1", ...input };
  },
}));
vi.mock("../../gateway/call.js", () => ({
  callGateway: async (req: { method: string; params: Record<string, unknown> }) => {
    h.gatewayCalls.push(req);
    if (req.method === "agent.wait") return { runId: req.params.runId, status: "ok" };
    if (req.method === "chat.history") {
      if (h.historyError) {
        return {
          messages: [
            {
              role: "assistant",
              content: [],
              stopReason: "error",
              errorMessage:
                '{"error":{"code":503,"message":"This model is currently experiencing high demand."}}',
            },
          ],
        };
      }
      return { messages: [{ role: "assistant", content: [{ type: "text", text: "4" }] }] };
    }
    return {};
  },
}));
vi.mock("../memory-admission.js", () => ({
  admitAgentSpawn: async () => null,
  toolQueueReporter: () => undefined,
}));
// Free disk space is machine state, not what this test covers: without this a
// host under the 15 GB floor holds every spawn waiting for the disk janitor.
vi.mock("../../infra/disk/disk-guard.js", () => ({
  admitDiskSpawn: async () => null,
  diskQueueReporter: () => undefined,
}));
vi.mock("../agent-concurrency-gate.js", () => ({ gateAgentSpawn: async () => null }));

import { createClaudeCoderTool, createCodexCoderTool } from "./claude-coder-tool.js";
import { CODER_SETUP_HINT, NO_CODER_REASON } from "../coder-install/readiness.js";

function details(result: unknown): Record<string, unknown> {
  const r = result as { details?: Record<string, unknown>; content?: Array<{ text?: string }> };
  return r.details ?? JSON.parse(r.content?.[0]?.text ?? "{}");
}

beforeEach(() => {
  h.choice = {
    kind: "embedded",
    reason: NO_CODER_REASON,
    checked: [
      {
        backend: "claude-code",
        usable: false,
        installed: false,
        auth: "none",
        reason: "Claude Code isn't installed",
      },
    ],
  };
  h.spawnCalls.length = 0;
  h.offers.length = 0;
  h.gatewayCalls.length = 0;
});

describe("coder tools with no usable CLI", () => {
  it("detach: hands the task to sessions_spawn and returns fallback:embedded + setup", async () => {
    const tool = createClaudeCoderTool({
      agentId: "main",
      agentSessionKey: "agent:main:main",
      agentChannel: "webchat",
    });
    const out = details(
      await tool.execute("call-1", { task: "fix the login bug", label: "login fix" }),
    );
    expect(out).toMatchObject({
      status: "accepted",
      mode: "detach",
      fallback: "embedded",
      reason: NO_CODER_REASON,
      setup: CODER_SETUP_HINT,
      requestedBackend: "claude-code",
      runId: "run-embedded-1",
      setupOffer: {
        kind: "connection",
        id: "coders",
        title: "Connect Claude Code / Codex",
        route: "/setup?view=coders",
        offerId: "offer-1",
      },
    });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0].args).toMatchObject({ task: "fix the login bug", label: "login fix" });
    expect(h.spawnCalls[0].opts).toMatchObject({
      agentSessionKey: "agent:main:main",
      agentChannel: "webchat",
      requesterAgentIdOverride: "main",
    });
    // The card goes into the requester's chat.
    expect(h.offers).toHaveLength(1);
    expect(h.offers[0]).toMatchObject({
      kind: "connection",
      title: "Connect Claude Code / Codex",
      requester: { sessionKey: "agent:main:main", agentId: "main" },
      target: { id: "coders", action: "connect", route: "/setup?view=coders" },
    });
    // No CLI was launched / no wait in detach mode.
    expect(h.gatewayCalls.map((c) => c.method)).not.toContain("agent.wait");
  });

  it("sync: waits for the embedded run and returns its answer", async () => {
    const tool = createCodexCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
    const out = details(await tool.execute("call-2", { task: "what is 2+2?", mode: "sync" }));
    expect(out).toMatchObject({
      status: "ok",
      mode: "sync",
      output: "4",
      fallback: "embedded",
      requestedBackend: "codex",
      setup: CODER_SETUP_HINT,
    });
    const wait = h.gatewayCalls.find((c) => c.method === "agent.wait");
    expect(wait?.params).toMatchObject({ runId: "run-embedded-1" });
  });

  it("sync: a run that ended on a model error is reported as an error, not an empty ok", async () => {
    h.historyError = true;
    try {
      const tool = createCodexCoderTool({ agentId: "main", agentSessionKey: "agent:main:main" });
      const out = details(await tool.execute("call-3", { task: "what is 2+2?", mode: "sync" }));
      expect(out).toMatchObject({ status: "error", fallback: "embedded", output: "" });
      expect(String(out.error)).toContain("high demand");
    } finally {
      h.historyError = false;
    }
  });
});
