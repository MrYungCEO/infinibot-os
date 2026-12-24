import { describe, expect, it } from "vitest";

import {
  ClaudeParser,
  CodexParser,
  GrokParser,
  cleanClaudeUserText,
  isInjectedContext,
  parseGeminiSession,
  parseOpenCodeRows,
  preview,
  readGrokSummary,
} from "./parsers.js";
import { CLAUDE_FIXTURE, CODEX_FIXTURE } from "./test-fixtures.js";

const j = (o: unknown) => JSON.stringify(o);

describe("Claude Code parser", () => {
  it("builds one reply per prompt with tool calls folded in", () => {
    const p = new ClaudeParser();
    for (const l of CLAUDE_FIXTURE) p.feed(l);
    const msgs = p.b.finish();
    expect(msgs.map((m) => [m.role, m.text])).toEqual([
      ["user", "Fix the login bug in auth.ts"],
      ["assistant", "Looking at auth.ts.\n\nFixed: the token check was inverted."],
      ["user", "/compact"],
    ]);
    expect(msgs[1].tools).toEqual([
      {
        id: "toolu_1",
        name: "Bash",
        input: "grep -n login auth.ts",
        status: "done",
        output: "12: function login() {",
      },
    ]);
    expect(msgs[1].model).toBe("claude-opus-5-5");
    expect(p.meta.cwd).toBe("/work/app");
    expect(p.gitBranch).toBe("main");
    expect(p.title()).toBe("Fix login bug");
    expect(p.lastPrompt).toBe("/compact");
  });

  it("cleans slash commands, bash input and noise", () => {
    expect(
      cleanClaudeUserText("<command-name>/model</command-name><command-args>opus</command-args>"),
    ).toBe("/model opus");
    expect(cleanClaudeUserText("<bash-input>ls -la</bash-input>")).toBe("! ls -la");
    expect(cleanClaudeUserText("<bash-stdout>x</bash-stdout><bash-stderr></bash-stderr>")).toBe("");
    expect(cleanClaudeUserText("hello <b>world</b>")).toBe("hello <b>world</b>");
  });
});

describe("Codex parser", () => {
  it("skips injected context and folds tool calls into the reply", () => {
    const p = new CodexParser();
    for (const l of CODEX_FIXTURE) p.feed(l);
    const msgs = p.b.finish();
    expect(msgs.map((m) => [m.role, m.text])).toEqual([
      ["user", "Add a /health route"],
      ["assistant", "Adding the route."],
      ["user", "now with gpt-x"],
      ["assistant", "⚠️ The 'gpt-x' model is not supported."],
    ]);
    expect(msgs[1].tools?.map((t) => [t.name, t.input, t.status, t.output])).toEqual([
      ["exec_command", "rg health src", "done", "src/app.ts:3"],
      ["apply_patch", "*** Begin Patch", "done", "Done!"],
    ]);
    expect(p.id).toBe("019e-codex");
    expect(p.meta.cwd).toBe("/work/api");
    expect(p.meta.model).toBe("gpt-5.6-sol");
    expect(p.source).toBe("cli");
    expect(p.firstPrompt).toBe("Add a /health route");
  });

  it("recognises injected context blocks", () => {
    expect(isInjectedContext("<environment_context><cwd>/x</cwd></environment_context>")).toBe(
      true,
    );
    expect(isInjectedContext("# AGENTS.md instructions for /x\n...")).toBe(true);
    expect(isInjectedContext("<session_context>\nThis is the Gemini CLI.")).toBe(true);
    expect(isInjectedContext("please fix <b>this</b>")).toBe(false);
  });
});

describe("Gemini CLI parser", () => {
  it("reads the JSON document format", () => {
    const g = parseGeminiSession(
      j({
        sessionId: "c8cd",
        projectHash: "9966",
        startTime: "2026-06-01T21:09:55.862Z",
        lastUpdated: "2026-06-01T21:10:06.111Z",
        messages: [
          { id: "1", timestamp: "2026-06-01T21:09:55.862Z", type: "user", content: "list files" },
          {
            id: "2",
            timestamp: "2026-06-01T21:10:06.111Z",
            type: "gemini",
            content: "Here they are.",
            model: "gemini-2.5-flash",
            toolCalls: [
              {
                id: "t1",
                name: "list_directory",
                args: { path: "." },
                status: "success",
                resultDisplay: "a.ts\nb.ts",
              },
            ],
          },
        ],
      }),
    );
    expect(g.id).toBe("c8cd");
    expect(g.transcript.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "list files"],
      ["assistant", "Here they are."],
    ]);
    expect(g.transcript.messages[1].tools?.[0]).toMatchObject({
      name: "list_directory",
      input: ".",
      status: "done",
      output: "a.ts\nb.ts",
    });
    expect(g.transcript.meta.model).toBe("gemini-2.5-flash");
  });

  it("reads the JSONL format (header, records, $set patches, replaced ids)", () => {
    const raw = [
      j({
        sessionId: "3ecf",
        projectHash: "0dbe",
        startTime: "2026-11-03T10:14:58.260Z",
        lastUpdated: "2026-11-03T10:14:58.260Z",
        kind: "main",
      }),
      j({
        id: "ctx",
        timestamp: "2026-11-03T10:14:58.261Z",
        type: "user",
        content: [{ text: "<session_context>\nThis is the Gemini CLI.\n</session_context>" }],
      }),
      j({
        id: "u",
        timestamp: "2026-11-03T10:15:00.000Z",
        type: "user",
        content: [{ text: "hi" }],
      }),
      j({ id: "g", timestamp: "2026-11-03T10:15:01.000Z", type: "gemini", content: "Hel" }),
      j({ id: "g", timestamp: "2026-11-03T10:15:02.000Z", type: "gemini", content: "Hello!" }),
      j({ $set: { lastUpdated: "2026-11-03T10:15:02.500Z" } }),
    ].join("\n");
    const g = parseGeminiSession(raw);
    expect(g.kind).toBe("main");
    expect(g.firstPrompt).toBe("hi");
    expect(g.transcript.messages.map((m) => m.text)).toEqual(["hi", "Hello!"]);
    expect(g.updatedAt).toBe(Date.parse("2026-11-03T10:15:02.500Z"));
  });
});

describe("Grok Build parser (ACP updates)", () => {
  it("joins streamed chunks and tool updates", () => {
    const p = new GrokParser();
    const lines = [
      j({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Refactor " } }),
      j({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "utils.ts" } }),
      j({
        params: {
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On " } },
        },
      }),
      j({
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it." } },
      }),
      j({
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "read_file",
        kind: "read",
        status: "pending",
        rawInput: { path: "utils.ts" },
      }),
      j({
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "export {}" } }],
      }),
      j({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } }),
      j({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " Done." } }),
      j({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "thanks" } }),
    ];
    for (const l of lines) p.feed(l);
    const msgs = p.b.finish();
    expect(msgs.map((m) => [m.role, m.text])).toEqual([
      ["user", "Refactor utils.ts"],
      ["assistant", "On it.\n\nDone."],
      ["user", "thanks"],
    ]);
    expect(msgs[1].tools?.[0]).toMatchObject({
      id: "c1",
      name: "read_file",
      input: "utils.ts",
      status: "done",
      output: "export {}",
    });
  });

  it("reads tolerant summary.json fields", () => {
    expect(
      readGrokSummary({
        generated_title: "Refactor utils",
        model_id: "grok-code",
        updated_at: "2026-11-01T00:00:00Z",
        message_counts: { user: 2, assistant: 2 },
      }),
    ).toMatchObject({
      title: "Refactor utils",
      model: "grok-code",
      messageCount: 4,
    });
  });
});

describe("OpenCode parser", () => {
  it("joins message + part rows", () => {
    const res = parseOpenCodeRows([
      {
        messageId: "m1",
        time: 1,
        messageData: j({ role: "user", time: { created: 1779893792315 } }),
        partData: j({ type: "text", text: "make the spawner swappable" }),
      },
      {
        messageId: "m1",
        time: 1,
        messageData: j({ role: "user" }),
        partData: j({ type: "text", text: "ctx", synthetic: true }),
      },
      {
        messageId: "m2",
        time: 2,
        messageData: j({ role: "assistant", modelID: "kimi-k2.6" }),
        partData: j({ type: "step-start" }),
      },
      {
        messageId: "m2",
        time: 2,
        messageData: j({ role: "assistant" }),
        partData: j({ type: "reasoning", text: "thinking" }),
      },
      {
        messageId: "m2",
        time: 2,
        messageData: j({ role: "assistant" }),
        partData: j({
          type: "tool",
          tool: "grep",
          callID: "g1",
          state: {
            status: "completed",
            input: { pattern: "spawner" },
            output: "Found 129 matches",
          },
        }),
      },
      {
        messageId: "m2",
        time: 2,
        messageData: j({ role: "assistant" }),
        partData: j({ type: "text", text: "Done." }),
      },
    ]);
    expect(res.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "make the spawner swappable"],
      ["assistant", "Done."],
    ]);
    expect(res.messages[1].tools?.[0]).toMatchObject({
      name: "grep",
      input: "spawner",
      status: "done",
      output: "Found 129 matches",
    });
    expect(res.model).toBe("kimi-k2.6");
    expect(res.firstPrompt).toBe("make the spawner swappable");
  });
});

describe("redaction", () => {
  it("masks secrets in previews and transcripts", () => {
    const key = ["sk", "ant", "api03", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef"].join("-");
    const out = preview(`use OPENAI_API_KEY=${key} please`) ?? "";
    expect(out).not.toContain(key);
    const p = new ClaudeParser();
    p.feed(
      j({ type: "user", message: { role: "user", content: `my token is ${key}` }, uuid: "x" }),
    );
    expect(p.b.finish()[0].text).not.toContain(key);
  });
});
