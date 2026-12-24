import { describe, expect, it } from "vitest";

import { ActivityParser, describeInput, describeTool } from "./activity-parser.js";
import { maskScreen, maskSecrets } from "./mask.js";

const feed = (events: unknown[], p = new ActivityParser()) => {
  p.push(
    events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n",
    1000,
  );
  return p;
};

describe("ActivityParser", () => {
  it("reads Claude Code: model, messages, tools with results, edits", () => {
    const p = feed([
      { type: "system", subtype: "init", model: "claude-opus-5-5", cwd: "/w", tools: ["Bash"] },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Looking at the page" },
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "pnpm test" } },
            {
              type: "tool_use",
              id: "t2",
              name: "Edit",
              input: { file_path: "/a/b/c/d/e.ts", old_string: "x", new_string: "x\ny\nz" },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: "ok 12", is_error: false }],
        },
      },
      { type: "result", is_error: false, result: "Looking at the page" },
    ]);
    expect(p.model).toBe("claude-opus-5-5");
    const [msg, run, edit, end] = p.since();
    expect(msg).toMatchObject({ kind: "message", text: "Looking at the page" });
    expect(run).toMatchObject({
      kind: "tool",
      tool: "Run",
      text: "pnpm test",
      status: "done",
      output: "ok 12",
    });
    expect(edit).toMatchObject({
      tool: "Edit",
      group: "edit",
      status: "running",
      text: "…/c/d/e.ts",
      added: 3,
      removed: 1,
    });
    expect(end.kind).toBe("result");
  });

  it("reads Codex, OpenCode, Grok and Gemini", () => {
    const codex = feed([
      {
        type: "item.started",
        item: { id: "i1", type: "command_execution", command: "/bin/bash -lc 'ls -la'" },
      },
      {
        type: "item.completed",
        item: {
          id: "i1",
          type: "command_execution",
          command: "/bin/bash -lc 'ls -la'",
          aggregated_output: "boom",
          exit_code: 2,
        },
      },
      { type: "item.completed", item: { id: "i2", type: "agent_message", text: "Done" } },
      { type: "turn.failed", error: { message: "limit" } },
    ]).since();
    expect(codex.map((i) => i.kind)).toEqual(["tool", "message", "error"]);
    expect(codex[0]).toMatchObject({ text: "ls -la", status: "error", output: "boom" });

    const open = feed([
      { type: "text", part: { type: "text", text: "hi" } },
      {
        type: "tool_use",
        part: {
          tool: "bash",
          callID: "c",
          state: { status: "completed", input: { command: "ls" }, output: "a" },
        },
      },
    ]).since();
    expect(open).toMatchObject([
      { kind: "message", text: "hi" },
      { tool: "Run", status: "done", output: "a" },
    ]);

    const grok = feed([
      { type: "thought", data: "The" },
      { type: "thought", data: " plan" },
      { type: "text", data: "I'll" },
      { type: "text", data: " start" },
      { type: "tool_call", toolCallId: "g", toolName: "read_file", rawInput: { path: "/x/y.ts" } },
      { type: "tool_call_update", toolCallId: "g", status: "completed", rawOutput: "file body" },
    ]).since();
    expect(grok).toMatchObject([
      { kind: "thinking", text: "The plan" },
      { kind: "message", text: "I'll start" },
      { tool: "Read", status: "done" },
    ]);
    expect(grok[2].output).toBeUndefined(); // file bodies are not shown

    const gemini = feed([
      { type: "init", model: "gemini-3-pro" },
      { type: "message", role: "assistant", content: "Hel", delta: true },
      { type: "message", role: "assistant", content: "lo", delta: true },
      {
        type: "tool_use",
        tool_id: "m",
        tool_name: "write_file",
        parameters: { file_path: "/q.ts", content: "a\nb" },
      },
      { type: "tool_result", tool_id: "m", status: "success", output: "" },
    ]);
    expect(gemini.model).toBe("gemini-3-pro");
    expect(gemini.since()).toMatchObject([
      { text: "Hello" },
      { tool: "Write", added: 2, status: "done" },
    ]);
  });

  it("never shows JSON: unknown events, cut lines and structured input", () => {
    const p = feed(
      ['tail of a line"}', { type: "rate_limit_event", x: 1 }, '{"type":"assistant","mess'],
      new ActivityParser(true),
    );
    expect(p.since()).toEqual([]);
    expect(describeInput({ action: "list", nested: { a: 1 }, limit: 3 })).toBe(
      "action list · limit 3",
    );
    expect(describeTool("mcp__infinibot__memory_search").tool).toBe("Memory search");
  });

  it("turns the RESULT block into its summary", () => {
    const text =
      'All set.\n\n<<<RESULT\n{"status":"done","summary":"Fixed the toggle","claims":[]}\nRESULT>>>';
    const items = feed([
      { type: "assistant", message: { content: [{ type: "text", text }] } },
    ]).since();
    expect(items.map((i) => i.text)).toEqual(["All set.", "Fixed the toggle"]);
  });

  it("joins lines split over chunks and re-sends only what changed", () => {
    const p = new ActivityParser();
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "sleep 1" } }],
      },
    });
    p.push(line.slice(0, 30));
    expect(p.since()).toHaveLength(0);
    p.push(`${line.slice(30)}\n`);
    const at = p.cursor;
    expect(p.since(at)).toHaveLength(0);
    feed([{ type: "tool_progress", parent_tool_use_id: "a", elapsed_time_seconds: 30 }], p);
    expect(p.since(at)).toMatchObject([{ n: 1, elapsed: 30 }]);
  });

  it("keeps plain text output and stays bounded", () => {
    expect(feed(["one", "two"]).since()).toMatchObject([{ kind: "output", text: "one\ntwo" }]);
    const p = feed(
      Array.from({ length: 600 }, (_, i) => ({ type: "text", part: { text: `m${i}` } })),
    );
    expect(p.since().length).toBeLessThanOrEqual(240);
    expect(p.since().at(-1)?.text).toBe("m599");
  });

  it("masks secrets in messages, commands and results", () => {
    const key = "sk-abcdefghijklmnopqrstuvwxyz123456";
    const items = feed([
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: `use ${key}` },
            { type: "tool_use", id: "s", name: "Bash", input: { command: `API_TOKEN=${key} run` } },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "s",
              content: `{"client_secret": "hunter2hunter2"}`,
            },
          ],
        },
      },
    ]).since();
    expect(JSON.stringify(items)).not.toContain(key);
    expect(JSON.stringify(items)).not.toContain("hunter2");
  });
});

describe("masking", () => {
  it("covers escaped JSON, URLs and colour-split screens", () => {
    expect(maskSecrets('{"c":"{\\"password\\": \\"hunter2hunter2\\"}"}')).not.toContain("hunter2");
    expect(maskSecrets("postgres://me:s3cretpw@db/x")).toBe("postgres://me:***@db/x");
    const screen = "\x1b[32mok\x1b[0m\ntoken=\x1b[1msk-abcdefgh\x1b[0mijklmnopqrstuvwx";
    const out = maskScreen(screen);
    expect(out).toContain("\x1b[32mok"); // safe lines keep their colours
    expect(out).not.toContain("ijklmnopqrstuvwx");
  });
});
