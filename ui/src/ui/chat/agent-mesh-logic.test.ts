import { describe, expect, it } from "vitest";

import sampleCalls from "./__fixtures__/mesh-sample-coder-calls.json";

import {
  backendLogo,
  elapsedOf,
  extractSpawns,
  formatElapsed,
  isTerminalRun,
  meshSummary,
  meshTone,
  mergeRun,
  normalizeToolName,
  parseSpawnResult,
  progressLabel,
  runFromSubagentRow,
  runFromVerification,
} from "./agent-mesh-logic";

const coderResult = (runId: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ status: "accepted", mode: "detach", runId, childSessionKey: `claude-code:${runId}`, ...extra }, null, 2);

describe("agent mesh: spawn extraction", () => {
  it("finds runs spawned by coder tools (native and MCP names) and sessions_spawn", () => {
    const spawns = extractSpawns([
      { name: "read", args: { path: "x" }, result: "file" },
      { name: "claude_coder", args: { label: "Fix login", task: "fix it" }, result: coderResult("r1") },
      { name: "mcp__infinibot__infinibot_codex_coder", args: { task: "Write the migration for users table now" }, result: coderResult("r2") },
      { name: "sessions_spawn", args: { label: "Research" }, result: JSON.stringify({ status: "accepted", runId: "r3", childSessionKey: "agent:main:subagent:x" }) },
      { name: "claude_coder", args: { label: "dupe" }, result: coderResult("r1") },
    ]);
    expect(spawns.map((s) => [s.runId, s.backend, s.label])).toEqual([
      ["r1", "claude-code", "Fix login"],
      ["r2", "codex", "Write the migration for users"],
      ["r3", "agent", "Research"],
    ]);
  });

  it("honours an explicit backend arg, skips errors and pending calls, accepts any tool with runId + childSessionKey", () => {
    const spawns = extractSpawns([
      { name: "claude_coder", args: { backend: "grok", label: "G" }, result: coderResult("g1") },
      { name: "claude_coder", args: { label: "E" }, result: JSON.stringify({ status: "error", error: "limit" }) },
      { name: "opencode_coder", args: { label: "P" } },
      { name: "goal_run", args: {}, result: `Started.\n${JSON.stringify({ runId: "x9", childSessionKey: "agent:main:goal:1" })}` },
      { name: "web_search", args: {}, result: JSON.stringify({ runId: "nope" }) },
    ]);
    expect(spawns.map((s) => `${s.runId}:${s.backend}`)).toEqual(["g1:grok", "x9:agent"]);
  });

  // Made-up cliTools rows in the stored shapes (2 plain-JSON MCP results, 5 MCP envelopes, 1 rejected call).
  const real = sampleCalls as Array<{ name: string; input?: string; output?: string; status?: string }>;
  const envelope = real.find((c) => c.name === "mcp__infinibot__infinibot_claude_coder" && c.output?.startsWith("{"))!.output!;

  it("plain JSON result", () => {
    const spawns = extractSpawns([{ name: "mcp__infinibot__claude_coder", args: real[0].input, result: real[0].output }]);
    expect(spawns).toEqual([
      expect.objectContaining({
        runId: "coder-plain-sample-1",
        childSessionKey: "agent:main:subagent:00000000-0000-4000-8000-000000000001",
        backend: "claude-code",
        tool: "claude_coder",
      }),
    ]);
  });

  it("unwraps the MCP envelope {success,result:{content:[{type:text,text}]}}", () => {
    expect(JSON.parse(envelope).result.content[0].type).toBe("text");
    const spawns = extractSpawns([{ name: "mcp__infinibot__infinibot_claude_coder", result: envelope }]);
    expect(spawns.map((s) => [s.runId, s.childSessionKey, s.backend])).toEqual([
      ["coder-wrapped-sample-3", "agent:main:subagent:00000000-0000-4000-8000-000000000003", "claude-code"],
    ]);
  });

  it("unwraps a bare content array, a nested result/details object and prose around the JSON", () => {
    const inner = coderResult("c1");
    expect(parseSpawnResult({ content: [{ type: "text", text: inner }] })?.runId).toBe("c1");
    expect(parseSpawnResult([{ type: "text", text: inner }])?.runId).toBe("c1");
    expect(parseSpawnResult({ ok: true, result: { runId: "c2", childSessionKey: "k" } })?.runId).toBe("c2");
    expect(parseSpawnResult({ details: { runId: "c3" } })?.runId).toBe("c3");
    expect(parseSpawnResult(JSON.stringify({ details: JSON.stringify({ runId: "c4" }) }))?.runId).toBe("c4");
    expect(parseSpawnResult(`Spawned it.\n${inner}\nDone.`)?.runId).toBe("c1");
    const spawns = extractSpawns([
      { name: "infinibot_codex_coder", result: JSON.stringify({ content: [{ type: "text", text: `ok ${inner} bye` }] }) },
      { name: "sessions_spawn", result: { result: { status: "accepted", runId: "obj1", childSessionKey: "agent:main:subagent:o" } } },
    ]);
    expect(spawns.map((s) => `${s.runId}:${s.backend}`)).toEqual(["c1:codex", "obj1:agent"]);
  });

  it("truncated envelope (TOOL_OUTPUT_MAX clip) still yields the spawn via the regex fallback", () => {
    const clipped = `${envelope.slice(0, 420)}…`;
    expect(() => JSON.parse(clipped)).toThrow();
    const spawns = extractSpawns([{ name: "mcp__infinibot__infinibot_claude_coder", result: clipped }]);
    expect(spawns.map((s) => [s.runId, s.childSessionKey])).toEqual([
      ["coder-wrapped-sample-3", "agent:main:subagent:00000000-0000-4000-8000-000000000003"],
    ]);
    // A non-spawn tool that merely mentions ids (e.g. reading a transcript) is not a spawn.
    expect(extractSpawns([{ name: "Read", result: clipped }])).toEqual([]);
  });

  it("rejected call and error envelopes are not spawns", () => {
    const rejected = real.find((c) => c.status === "error")!;
    expect(extractSpawns([{ name: rejected.name, args: rejected.input, result: rejected.output }])).toEqual([]);
    const errEnv = JSON.stringify({ success: true, result: { content: [{ type: "text", text: JSON.stringify({ status: "error", runId: "e1", error: "limit" }) }], isError: false } });
    expect(extractSpawns([{ name: "mcp__infinibot__infinibot_claude_coder", result: errEnv }])).toEqual([]);
  });

  it("dedupes the same runId across plain and enveloped results", () => {
    const plain = coderResult("dup1");
    const env = JSON.stringify({ success: true, result: { content: [{ type: "text", text: plain }], isError: false }, sourceNodeId: "local" });
    const spawns = extractSpawns([
      { name: "claude_coder", result: plain },
      { name: "mcp__infinibot__infinibot_claude_coder", result: env },
      { name: "mcp__infinibot__infinibot_claude_coder", result: env.slice(0, 120) },
    ]);
    expect(spawns.map((s) => s.runId)).toEqual(["dup1"]);
  });

  it("reads 8 stored calls: 7 spawns detected", () => {
    expect(real).toHaveLength(8);
    const spawns = extractSpawns(real.map((c) => ({ name: c.name, args: c.input, result: c.output })));
    expect(spawns).toHaveLength(7);
    expect(new Set(spawns.map((s) => s.runId)).size).toBe(7);
    expect(spawns.every((s) => s.runId.startsWith("coder-") && s.childSessionKey?.startsWith("agent:main:subagent:"))).toBe(true);
    expect(spawns.filter((s) => s.tool === "claude_coder")).toHaveLength(7);
    // Stored inputs are clipped JSON; labels still come through.
    expect(spawns.map((s) => s.label)).toEqual([
      "Sample task 1",
      "Sample task 2",
      "Sample task 3",
      "Sample task 4",
      "Sample task 6",
      "Sample task 7",
      "Sample task 8",
    ]);
  });

  it("normalizes tool names", () => {
    expect(normalizeToolName("mcp__infinibot__infinibot_grok_coder")).toBe("grok_coder");
    expect(normalizeToolName("infinibot_sessions_spawn")).toBe("sessions_spawn");
  });
});

describe("agent mesh: status", () => {
  it("verification verdict wins over raw status", () => {
    expect(meshTone({ runId: "a", status: "completed", verification: "verified" })).toBe("verified");
    expect(meshTone({ runId: "a", status: "completed", verification: "unverified" })).toBe("unverified");
    expect(meshTone({ runId: "a", status: "working" })).toBe("running");
    expect(meshTone({ runId: "a", status: "error" })).toBe("failed");
    expect(meshTone({ runId: "a", status: "completed" })).toBe("unverified");
    expect(meshTone({ runId: "a", verification: "reviewing" })).toBe("reviewing");
    expect(meshTone(undefined)).toBe("running");
  });

  it("terminal runs stop the live loop", () => {
    expect(isTerminalRun({ runId: "a", verification: "verified" })).toBe(true);
    expect(isTerminalRun({ runId: "a", status: "running" })).toBe(false);
    expect(isTerminalRun(undefined)).toBe(false);
  });

  it("progress, elapsed and summary labels", () => {
    expect(progressLabel({ runId: "a", progress: 42, checkpoint: "Running tests" })).toBe("42% · Running tests");
    expect(progressLabel({ runId: "a", progress: 100 })).toBe("");
    expect(formatElapsed(8_000)).toBe("8s");
    expect(formatElapsed(192_000)).toBe("3m 12s");
    expect(formatElapsed(3_840_000)).toBe("1h 04m");
    expect(elapsedOf({ runId: "a", startedAt: 1000, endedAt: 61_000 }, 999_999)).toBe("1m 00s");
    const runs = new Map([
      ["a", { runId: "a", status: "working" }],
      ["b", { runId: "b", verification: "verified" }],
    ]);
    expect(meshSummary([{ runId: "a" }, { runId: "b" }, { runId: "c" }] as never, runs)).toBe("2 running · 1 verified");
  });

  it("logos: OpenAI for Codex, InfiniBot (null) for gateway agents", () => {
    expect(backendLogo("codex")).toBe("openai");
    expect(backendLogo("claude-code")).toBe("claude");
    expect(backendLogo("agent")).toBeNull();
  });
});

describe("agent mesh: store folding", () => {
  it("folds subagents.list rows and verification records, defined fields winning", () => {
    const a = runFromSubagentRow({ runId: "r", status: "working", progress: 30, currentCheckpoint: "Build", createdAt: 5, coderBackend: "codex" })!;
    const b = runFromVerification({ runId: "r", state: "verified", terminalAt: 99, label: "Fix" })!;
    const merged = mergeRun(a, b);
    expect(merged).toMatchObject({ runId: "r", status: "working", progress: 30, verification: "verified", endedAt: 99, label: "Fix", backend: "codex", startedAt: 5 });
    expect(runFromSubagentRow({})).toBeNull();
  });
});
