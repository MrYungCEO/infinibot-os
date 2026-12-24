/**
 * subagents_list must see coder runs started by OTHER requesters (another
 * chat, an MCP client such as an external Claude Code orchestrator). On 11-04
 * the chat agent reported "0 active" while coder-voice-stt-not-transcribing-…
 * (spawned over MCP claude_coder) was live, because the tool always scoped
 * subagents.list to the caller's own session.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const callGateway = vi.fn();
vi.mock("../../gateway/call.js", () => ({ callGateway }));

const { createSubagentsListTool } = await import("./subagents-list-tool.js");

const parse = (r: unknown) =>
  JSON.parse((r as { content: Array<{ text: string }> }).content[0].text);

const CHAT_KEY = "agent:main:main";
const MCP_KEY = "agent:main:mcp-user-1251432";
const now = Date.now();
const mcpRun = {
  runId: "coder-voice-stt-not-transcribing-client-0gg5",
  sessionKey: "agent:main:subagent:abc",
  requesterSessionKey: MCP_KEY,
  label: "Voice STT not transcribing (client side)",
  task: "Fix the voice chat: STT never transcribes on the client …",
  status: "working",
  progress: 70,
  checkpoints: [],
  currentCheckpoint: "Running vitest for voice-stt",
  createdAt: now - 27 * 60_000,
  startedAt: now - 27 * 60_000,
  lastUpdateAt: now - 30_000,
  recentUpdates: [
    { status: "working", message: "tests green, writing report", timestamp: now - 30_000 },
  ],
  coderBackend: "claude-code",
};
const finishedRun = {
  ...mcpRun,
  runId: "coder-old-run",
  requesterSessionKey: CHAT_KEY,
  label: "Old run",
  status: "completed",
  endedAt: now - 60_000,
  outcome: { status: "ok" },
  lastUpdateAt: now - 60_000,
};

function globalBoard(params: { requesterSessionKey?: string }) {
  const all = [finishedRun, mcpRun];
  const subagents = params.requesterSessionKey
    ? all.filter((r) => r.requesterSessionKey === params.requesterSessionKey)
    : all;
  return { ok: true, subagents, total: subagents.length, serverTime: now };
}

describe("subagents_list cross-requester visibility", () => {
  beforeEach(() => {
    callGateway.mockReset();
    callGateway.mockImplementation(async ({ params }) => globalBoard(params));
  });

  it("a top-level chat sees coder runs spawned by an MCP client (global by default)", async () => {
    const tool = createSubagentsListTool({ agentSessionKey: CHAT_KEY });
    const out = parse(await tool.execute("c", {}));
    expect(callGateway.mock.calls[0][0].params.requesterSessionKey).toBeUndefined();
    expect(out.scope).toBe("all");
    expect(out.live).toBe(1);
    expect(out.subagents[0]).toMatchObject({
      runId: "coder-voice-stt-not-transcribing-client-0gg5",
      live: true,
      label: "Voice STT not transcribing (client side)",
      task: expect.stringContaining("STT never transcribes"),
      currentCheckpoint: "Running vitest for voice-stt",
      lastUpdate: "tests green, writing report",
      backend: "claude-code",
      mine: false,
    });
    expect(out.subagents[0].startedBy).toMatch(/MCP client/);
    expect(out.subagents[0].age).toMatch(/^27m/);
    // Finished run is listed after the live one, marked not live + mine.
    expect(out.subagents[1]).toMatchObject({ runId: "coder-old-run", live: false, mine: true });
  });

  it("scope:'mine' stays scoped but surfaces live runs elsewhere instead of saying 'none'", async () => {
    const tool = createSubagentsListTool({ agentSessionKey: CHAT_KEY });
    const out = parse(await tool.execute("c", { scope: "mine" }));
    expect(callGateway.mock.calls[0][0].params.requesterSessionKey).toBe(CHAT_KEY);
    expect(out.live).toBe(0);
    expect(out.elsewhere).toHaveLength(1);
    expect(out.elsewhere[0].runId).toBe("coder-voice-stt-not-transcribing-client-0gg5");
    expect(out.note).toMatch(/other sessions\/clients are live/);
  });

  it("a sub-agent caller defaults to its own runs", async () => {
    const tool = createSubagentsListTool({ agentSessionKey: "agent:main:subagent:child-1" });
    const out = parse(await tool.execute("c", {}));
    expect(out.scope).toBe("mine");
    expect(callGateway.mock.calls[0][0].params.requesterSessionKey).toBe(
      "agent:main:subagent:child-1",
    );
  });

  it("asks the server for a one-update tail so lastUpdate is filled in compact mode", async () => {
    const tool = createSubagentsListTool({ agentSessionKey: CHAT_KEY });
    await tool.execute("c", {});
    expect(callGateway.mock.calls[0][0].params).toMatchObject({ compact: false, updatesTail: 1 });
  });

  it("says plainly when nothing is live anywhere", async () => {
    callGateway.mockImplementation(async () => ({ ok: true, subagents: [finishedRun], total: 1 }));
    const tool = createSubagentsListTool({ agentSessionKey: CHAT_KEY });
    const out = parse(await tool.execute("c", {}));
    expect(out.live).toBe(0);
    expect(out.note).toMatch(/No sub-agent or coder runs are live/);
  });
});
