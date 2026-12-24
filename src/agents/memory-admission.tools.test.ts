/**
 * The real spawn tools return the memory-pressure refusal as a normal tool
 * error (status:"error" JSON result) — never a throw / crash.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./memory-admission.js", async (orig) => {
  const real = await orig<typeof import("./memory-admission.js")>();
  return {
    ...real,
    admitAgentSpawn: vi.fn(async (kind: string) => ({
      code: "memory_pressure",
      message: `Not starting ${kind}: only 1.2 GB free`,
      availableMb: 1200,
      hardFloorMb: 2048,
      topSessions: [{ session: "infinibot_spawn_coder_x", rssMb: 700 }],
    })),
  };
});

// Free disk space is machine state, not what this test covers: without this a
// host under the 15 GB floor holds every spawn waiting for the disk janitor.
vi.mock("../infra/disk/disk-guard.js", () => ({
  admitDiskSpawn: async () => null,
  diskQueueReporter: () => undefined,
}));

const {
  createClaudeCoderTool,
  createCodexCoderTool,
  createOpenCodeCoderTool,
  createGrokCoderTool,
} = await import("./tools/claude-coder-tool.js");
const { createSessionsSpawnTool } = await import("./tools/sessions-spawn-tool.js");
const { admitAgentSpawn } = await import("./memory-admission.js");

function details(result: unknown): Record<string, unknown> {
  const r = result as { details?: Record<string, unknown>; content?: Array<{ text?: string }> };
  return r.details ?? JSON.parse(r.content?.[0]?.text ?? "{}");
}

afterEach(() => vi.mocked(admitAgentSpawn).mockClear());

describe("spawn tools under memory pressure", () => {
  it.each([
    ["claude_coder", () => createClaudeCoderTool({ agentId: "main" }), "coder"],
    ["codex_coder", () => createCodexCoderTool({ agentId: "main" }), "coder"],
    ["opencode_coder", () => createOpenCodeCoderTool({ agentId: "main" }), "coder"],
    ["grok_coder", () => createGrokCoderTool({ agentId: "main" }), "coder"],
    [
      "sessions_spawn",
      () => createSessionsSpawnTool({ agentSessionKey: "agent:main:main" }),
      "agent",
    ],
  ] as const)("%s returns a memory_pressure tool error", async (_name, make, kind) => {
    const tool = make();
    const result = await tool.execute("call-1", { task: "build the thing" });
    const d = details(result);
    expect(d.status).toBe("error");
    expect(d.code).toBe("memory_pressure");
    expect(String(d.error)).toContain("Not starting");
    expect(admitAgentSpawn).toHaveBeenCalledWith(kind, expect.objectContaining({}));
  });
});
