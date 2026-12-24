import { describe, expect, it } from "vitest";
import type { ToolActivity } from "../../../../../src/shared/group-chat/activity.js";
import { spawnsFromActivity } from "./mesh-spawns";

const act = (p: Partial<ToolActivity>): ToolActivity => ({ tool: "exec", summary: "", ok: true, ...p });

describe("spawnsFromActivity", () => {
  it("maps a spawn entry to a SpawnRef", () => {
    expect(spawnsFromActivity([act({ tool: "claude_coder", summary: "fix login", spawnedRunId: "run-1" })])).toEqual([
      { runId: "run-1", label: "fix login", backend: "claude-code", tool: "claude_coder" },
    ]);
  });

  it("dedups by runId", () => {
    const out = spawnsFromActivity([
      act({ tool: "codex_coder", summary: "a", spawnedRunId: "r1" }),
      act({ tool: "codex_coder", summary: "b", spawnedRunId: "r1" }),
      act({ tool: "grok_coder", summary: "c", spawnedRunId: "r2" }),
    ]);
    expect(out.map((s) => [s.runId, s.label, s.backend])).toEqual([
      ["r1", "a", "codex"],
      ["r2", "c", "grok"],
    ]);
  });

  it("skips entries without a non-empty spawnedRunId", () => {
    expect(
      spawnsFromActivity([
        act({ tool: "exec", summary: "git push" }),
        act({ tool: "claude_coder", summary: "x", spawnedRunId: "" }),
        act({ tool: "claude_coder", summary: "y", spawnedRunId: "   " }),
      ]),
    ).toEqual([]);
    expect(spawnsFromActivity(undefined)).toEqual([]);
  });

  it("maps MCP-prefixed tool names to the right backend", () => {
    const out = spawnsFromActivity([
      act({ tool: "mcp__infinibot__infinibot_opencode_coder", summary: "o", spawnedRunId: "m1" }),
      act({ tool: "mcp__infinibot__gemini_coder", summary: "g", spawnedRunId: "m2" }),
      act({ tool: "mcp__infinibot__sessions_spawn", summary: "s", spawnedRunId: "m3" }),
    ]);
    expect(out.map((s) => [s.tool, s.backend])).toEqual([
      ["opencode_coder", "opencode"],
      ["gemini_coder", "gemini"],
      ["sessions_spawn", "agent"],
    ]);
  });

  it("unknown tool falls back to backend 'agent'", () => {
    expect(spawnsFromActivity([act({ tool: "queue_run", summary: "q", spawnedRunId: "q1" })])[0].backend).toBe("agent");
  });
});
