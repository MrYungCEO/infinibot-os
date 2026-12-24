import type { StreamFn } from "@mariozechner/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent, Context, Model } from "@mariozechner/pi-ai";
import { AssistantMessageEventStream } from "@mariozechner/pi-ai/dist/utils/event-stream.js";
import { describe, expect, it } from "vitest";
import { createKanbanTool } from "../tools/kanban-tool.js";
import { createNotesTool } from "../tools/notes-tool.js";
import { createResearchTool } from "../tools/research-tool.js";
import { createWebFetchTool } from "../tools/web-fetch.js";
import {
  detectTextToolCalls,
  looksLikeTextToolCallStart,
  shouldRecoverTextToolCalls,
  TEXT_TOOL_CALL_NUDGE,
  type TextToolSpec,
  wrapStreamFnTextToolCalls,
} from "./text-tool-calls.js";

const kanban: TextToolSpec = {
  name: "kanban",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list_projects", "list_tasks", "create_task"] },
      query: { type: "string" },
      title: { type: "string" },
      limit: { type: "number" },
    },
    required: ["action"],
  },
};
const webFetch: TextToolSpec = {
  name: "web_fetch",
  parameters: {
    type: "object",
    properties: { url: { type: "string" }, maxChars: { type: "number" } },
    required: ["url"],
  },
};
const notes: TextToolSpec = {
  name: "notes",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "search", "create"] },
      query: { type: "string" },
    },
    required: ["action"],
  },
};
const memorySearch: TextToolSpec = {
  name: "memory_search",
  parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const webSearch: TextToolSpec = {
  name: "web_search",
  parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};
const TOOLS = [kanban, webFetch, notes];

// The exact text gpt-oss:120b (ollama-cloud) returned on 2026-10-26T10:01:25Z,
// run f646bc63, session 3feeb406 — stopReason "stop", no tool_call.
const REAL_TRANSCRIPT_TEXT = '{\n  "action": "list_projects",\n  "query": "infinibot"\n}';
const REAL_THINKING =
  'We need to call kanban action list_projects with query "infinibot". Also web_fetch of that URL. ' +
  "Then combine results: number of projects matched, page title. We'll call kanban first, then web_fetch. Use the kanban tool.";
const REAL_USER =
  'Tool test: in ONE step call kanban (action list_projects, query "infinibot") and web_fetch https://infinibotos.com in parallel. Then reply in one line: number of projects matched + the page title.';

describe("detectTextToolCalls", () => {
  it("regression 10-26: bare gpt-oss args → kanban (real CMO tool schemas)", () => {
    const real = [
      createKanbanTool({ agentId: "cmo" }),
      createWebFetchTool({}),
      createNotesTool({ agentId: "cmo" }),
      createResearchTool({ agentId: "cmo" }),
    ].filter(Boolean) as unknown as TextToolSpec[];
    expect(real.map((t) => t.name)).toContain("kanban");
    const det = detectTextToolCalls(REAL_TRANSCRIPT_TEXT, real, {
      hint: `${REAL_THINKING}\n${REAL_USER}`,
    });
    expect(det).toMatchObject({
      kind: "calls",
      calls: [{ name: "kanban", arguments: { action: "list_projects", query: "infinibot" } }],
    });
    // Without any hint it is still unambiguous: only kanban's action enum has list_projects.
    const bare = detectTextToolCalls(REAL_TRANSCRIPT_TEXT, real);
    expect(bare).toMatchObject({ kind: "calls", calls: [{ name: "kanban" }] });
  });

  it("bare JSON matching exactly one schema", () => {
    expect(detectTextToolCalls('{"url":"https://infinibotos.com"}', TOOLS)).toMatchObject({
      kind: "calls",
      pattern: "bare-json-args",
      calls: [{ name: "web_fetch", arguments: { url: "https://infinibotos.com" } }],
      residualText: "",
    });
  });

  it("```json fences", () => {
    const text = '```json\n{"action": "list_tasks", "limit": 5}\n```';
    expect(detectTextToolCalls(text, TOOLS)).toMatchObject({
      kind: "calls",
      pattern: "fenced-json-args",
      calls: [{ name: "kanban", arguments: { action: "list_tasks", limit: 5 } }],
    });
    const named = '```\n{"name": "web_fetch", "arguments": {"url": "https://a.b"}}\n```';
    expect(detectTextToolCalls(named, TOOLS)).toMatchObject({
      kind: "calls",
      calls: [{ name: "web_fetch", arguments: { url: "https://a.b" } }],
    });
  });

  it('{"name":..,"arguments":..} incl. stringified arguments, OpenAI function shape and arrays', () => {
    expect(
      detectTextToolCalls(
        '{"name":"kanban","arguments":"{\\"action\\":\\"list_projects\\"}"}',
        TOOLS,
      ),
    ).toMatchObject({
      kind: "calls",
      calls: [{ name: "kanban", arguments: { action: "list_projects" } }],
    });
    expect(
      detectTextToolCalls(
        '{"type":"function","function":{"name":"web_fetch","arguments":{"url":"https://x.y"}}}',
        TOOLS,
      ),
    ).toMatchObject({ kind: "calls", calls: [{ name: "web_fetch" }] });
    const parallel =
      '[{"name":"kanban","parameters":{"action":"list_projects","query":"infinibot"}},{"name":"web_fetch","parameters":{"url":"https://infinibotos.com"}}]';
    expect(detectTextToolCalls(parallel, TOOLS)).toMatchObject({
      kind: "calls",
      calls: [{ name: "kanban" }, { name: "web_fetch" }],
    });
  });

  it("<tool_call> JSON (Qwen/Hermes), several in a row, with prose kept as residual", () => {
    const text =
      'Let me check both.\n<tool_call>\n{"name": "kanban", "arguments": {"action": "list_projects", "query": "infinibot"}}\n</tool_call>\n<tool_call>\n{"name": "web_fetch", "arguments": {"url": "https://infinibotos.com"}}\n</tool_call>';
    expect(detectTextToolCalls(text, TOOLS)).toMatchObject({
      kind: "calls",
      pattern: "tool_call-tag",
      calls: [
        { name: "kanban", arguments: { action: "list_projects", query: "infinibot" } },
        { name: "web_fetch", arguments: { url: "https://infinibotos.com" } },
      ],
      residualText: "Let me check both.",
    });
  });

  it("Qwen <function=…> XML, with and without <tool_call>, coercing numbers", () => {
    const wrapped =
      "<tool_call>\n<function=kanban>\n<parameter=action>\nlist_tasks\n</parameter>\n<parameter=limit>\n3\n</parameter>\n</function>\n</tool_call>";
    expect(detectTextToolCalls(wrapped, TOOLS)).toMatchObject({
      kind: "calls",
      calls: [{ name: "kanban", arguments: { action: "list_tasks", limit: 3 } }],
    });
    const bare =
      "<function=web_fetch>\n<parameter=url>\nhttps://infinibotos.com\n</parameter>\n</function>";
    expect(detectTextToolCalls(bare, TOOLS)).toMatchObject({
      kind: "calls",
      pattern: "function-xml",
      calls: [{ name: "web_fetch", arguments: { url: "https://infinibotos.com" } }],
    });
  });

  it("gpt-oss harmony leakage (to=functions.X … <|call|>)", () => {
    const full =
      '<|start|>assistant<|channel|>commentary to=functions.kanban <|constrain|>json<|message|>{"action":"list_projects","query":"infinibot"}<|call|>';
    expect(detectTextToolCalls(full, TOOLS)).toMatchObject({
      kind: "calls",
      pattern: "harmony",
      calls: [{ name: "kanban", arguments: { action: "list_projects", query: "infinibot" } }],
      residualText: "",
    });
    const terse =
      'commentary to=functions.web_fetch json{"url":"https://infinibotos.com"}\ncommentary to=functions.kanban json{"action":"list_projects"}';
    expect(detectTextToolCalls(terse, TOOLS)).toMatchObject({
      kind: "calls",
      calls: [{ name: "web_fetch" }, { name: "kanban" }],
    });
  });

  it("allowlist: never produces a tool that isn't in the request", () => {
    const exec = '<tool_call>{"name":"exec","arguments":{"command":"rm -rf /"}}</tool_call>';
    expect(detectTextToolCalls(exec, TOOLS)).toMatchObject({ kind: "ambiguous" });
    expect(
      detectTextToolCalls('{"name":"exec","arguments":{"command":"ls"}}', TOOLS),
    ).toMatchObject({
      kind: "ambiguous",
    });
    expect(
      detectTextToolCalls('to=functions.exec <|message|>{"command":"ls"}<|call|>', TOOLS),
    ).toMatchObject({ kind: "ambiguous" });
    // web_fetch args, but web_fetch isn't allowed for this agent → no call.
    expect(detectTextToolCalls('{"url":"https://x.y"}', [kanban, notes]).kind).not.toBe("calls");
  });

  it("ambiguous: bare args that fit several tools and nothing names one", () => {
    const det = detectTextToolCalls('{"query":"infinibot"}', [memorySearch, webSearch]);
    expect(det).toMatchObject({ kind: "ambiguous" });
    // …but a unique mention in the reasoning/user text breaks the tie.
    expect(
      detectTextToolCalls('{"query":"infinibot"}', [memorySearch, webSearch], {
        hint: "I'll use web_search for this",
      }),
    ).toMatchObject({ kind: "calls", calls: [{ name: "web_search" }] });
    // kanban vs notes both have action+query; only kanban's enum has list_projects.
    expect(detectTextToolCalls(REAL_TRANSCRIPT_TEXT, TOOLS)).toMatchObject({
      kind: "calls",
      calls: [{ name: "kanban" }],
    });
  });

  it("leaves ordinary replies and requested JSON alone", () => {
    expect(detectTextToolCalls("The board has 3 projects.", TOOLS)).toEqual({ kind: "none" });
    expect(detectTextToolCalls('{"title":"My reel","hook":"wait for it"}', TOOLS)).toEqual({
      kind: "none",
    });
    expect(
      detectTextToolCalls(
        '```json\n[{"id":"b1","text":"hook"},{"id":"b2","text":"cta"}]\n```',
        TOOLS,
      ),
    ).toEqual({ kind: "none" });
    expect(
      detectTextToolCalls('Here is the plan:\n```json\n{"url":"x"}\n```\nThoughts?', TOOLS),
    ).toEqual({
      kind: "none",
    });
    expect(detectTextToolCalls("{}", TOOLS)).toEqual({ kind: "none" });
    expect(detectTextToolCalls('{"action":"list_projects"}', [])).toEqual({ kind: "none" });
  });

  it("streaming pre-check", () => {
    expect(looksLikeTextToolCallStart("  {")).toBe(true);
    expect(looksLikeTextToolCallStart("```json")).toBe(true);
    expect(looksLikeTextToolCallStart("<tool_call>")).toBe(true);
    expect(looksLikeTextToolCallStart("commentary to=functions.kanban")).toBe(true);
    expect(looksLikeTextToolCallStart("Sure — ")).toBe(false);
  });

  it("only on chat-completions models unless overridden", () => {
    expect(shouldRecoverTextToolCalls({ api: "openai-completions", env: {} })).toBe(true);
    expect(shouldRecoverTextToolCalls({ api: "anthropic-messages", env: {} })).toBe(false);
    expect(
      shouldRecoverTextToolCalls({
        api: "openai-completions",
        env: { INFINIBOT_TEXT_TOOLCALL_RECOVERY: "0" },
      }),
    ).toBe(false);
  });
});

// ── stream wrapper ────────────────────────────────────────────

const model = {
  id: "gpt-oss:120b",
  api: "openai-completions",
  provider: "ollama-cloud",
} as unknown as Model<"openai-completions">;

function assistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
) {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "ollama-cloud",
    model: "gpt-oss:120b",
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  } as AssistantMessage;
}

/** Fake provider that streams `final` as start → text deltas → done. */
function scripted(finals: AssistantMessage[], seen: Context[]): StreamFn {
  return (_m, ctx) => {
    seen.push(ctx);
    const final = finals[Math.min(seen.length - 1, finals.length - 1)];
    const s = new AssistantMessageEventStream();
    queueMicrotask(() => {
      const partial = assistant([]);
      s.push({ type: "start", partial });
      for (const block of final.content) {
        if (block.type === "text") {
          const t = { type: "text" as const, text: "" };
          partial.content.push(t);
          s.push({ type: "text_start", contentIndex: 0, partial });
          for (const ch of block.text.match(/.{1,6}/gs) ?? []) {
            t.text += ch;
            s.push({ type: "text_delta", contentIndex: 0, delta: ch, partial });
          }
          s.push({ type: "text_end", contentIndex: 0, content: t.text, partial });
        } else if (block.type === "toolCall") {
          partial.content.push(block);
          s.push({ type: "toolcall_start", contentIndex: 0, partial });
          s.push({ type: "toolcall_end", contentIndex: 0, toolCall: block, partial });
        }
      }
      s.push({ type: "done", reason: final.stopReason as "stop", message: final });
      s.end();
    });
    return s;
  };
}

async function drain(stream: ReturnType<StreamFn>) {
  const s = await stream;
  const events: AssistantMessageEvent[] = [];
  for await (const ev of s) events.push(ev);
  return { events, result: await s.result() };
}

const ctx: Context = {
  systemPrompt: "sys",
  messages: [{ role: "user", content: REAL_USER, timestamp: 1 }],
  tools: TOOLS as Context["tools"],
};

describe("wrapStreamFnTextToolCalls", () => {
  it("regression 10-26: turns the printed kanban args into a real tool call, hides the raw JSON", async () => {
    const seen: Context[] = [];
    const wrapped = wrapStreamFnTextToolCalls(
      scripted(
        [
          assistant([
            { type: "thinking", thinking: REAL_THINKING },
            { type: "text", text: REAL_TRANSCRIPT_TEXT },
          ]),
        ],
        seen,
      ),
    );
    const { events, result } = await drain(wrapped(model, ctx, {}));
    expect(seen).toHaveLength(1);
    expect(result.stopReason).toBe("toolUse");
    const calls = result.content.filter((c) => c.type === "toolCall");
    expect(calls).toMatchObject([
      {
        type: "toolCall",
        name: "kanban",
        arguments: { action: "list_projects", query: "infinibot" },
      },
    ]);
    expect((calls[0] as { id: string }).id).toMatch(/^call_text_/);
    expect(result.content.some((c) => c.type === "text")).toBe(false);
    expect(result.content.some((c) => c.type === "thinking")).toBe(true);
    // Raw JSON never streamed to the user.
    expect(events.some((e) => e.type === "text_delta")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", message: { stopReason: "toolUse" } });
  });

  it("passes normal prose through live and unchanged", async () => {
    const seen: Context[] = [];
    const wrapped = wrapStreamFnTextToolCalls(
      scripted(
        [assistant([{ type: "text", text: "3 projects match; title: InfiniBot OS" }])],
        seen,
      ),
    );
    const { events, result } = await drain(wrapped(model, ctx, {}));
    expect(result.stopReason).toBe("stop");
    expect(events.filter((e) => e.type === "text_delta").length).toBeGreaterThan(0);
    expect(seen).toHaveLength(1);
  });

  it("passes real tool calls through untouched", async () => {
    const seen: Context[] = [];
    const real = assistant(
      [
        { type: "toolCall", id: "call_a", name: "kanban", arguments: { action: "list_projects" } },
        { type: "toolCall", id: "call_b", name: "web_fetch", arguments: { url: "https://x.y" } },
      ],
      "toolUse",
    );
    const { result } = await drain(
      wrapStreamFnTextToolCalls(scripted([real], seen))(model, ctx, {}),
    );
    expect(result).toBe(real);
  });

  it("ambiguous → one corrective nudge; a real tool call on retry is used", async () => {
    const seen: Context[] = [];
    const tools = [memorySearch, webSearch] as Context["tools"];
    const retry = assistant(
      [{ type: "toolCall", id: "call_r", name: "web_search", arguments: { query: "infinibot" } }],
      "toolUse",
    );
    const wrapped = wrapStreamFnTextToolCalls(
      scripted([assistant([{ type: "text", text: '{"query":"infinibot"}' }]), retry], seen),
    );
    const { result } = await drain(
      wrapped(
        model,
        { ...ctx, messages: [{ role: "user", content: "find it", timestamp: 1 }], tools },
        {},
      ),
    );
    expect(seen).toHaveLength(2);
    const nudge = seen[1].messages.at(-1);
    expect(nudge).toMatchObject({ role: "user", content: TEXT_TOOL_CALL_NUDGE });
    expect(seen[1].messages.at(-2)).toMatchObject({ role: "assistant" });
    expect(result.content).toMatchObject([{ type: "toolCall", name: "web_search" }]);
    expect(result.usage.input).toBe(20);
  });

  it("ambiguous twice → never executes, returns the retry's reply (no infinite nudging)", async () => {
    const seen: Context[] = [];
    const tools = [memorySearch, webSearch] as Context["tools"];
    const wrapped = wrapStreamFnTextToolCalls(
      scripted([assistant([{ type: "text", text: '{"query":"infinibot"}' }])], seen),
    );
    const { result } = await drain(
      wrapped(
        model,
        { ...ctx, messages: [{ role: "user", content: "find it", timestamp: 1 }], tools },
        {},
      ),
    );
    expect(seen).toHaveLength(2);
    expect(result.stopReason).toBe("stop");
    expect(result.content.some((c) => c.type === "toolCall")).toBe(false);
  });

  it("disallowed tool printed as text is never executed", async () => {
    const seen: Context[] = [];
    const wrapped = wrapStreamFnTextToolCalls(
      scripted(
        [
          assistant([
            {
              type: "text",
              text: '<tool_call>{"name":"exec","arguments":{"command":"ls"}}</tool_call>',
            },
          ]),
        ],
        seen,
      ),
    );
    const { result } = await drain(wrapped(model, ctx, {}));
    expect(result.content.some((c) => c.type === "toolCall")).toBe(false);
  });

  it("no tools in the request → untouched", async () => {
    const seen: Context[] = [];
    const msg = assistant([{ type: "text", text: REAL_TRANSCRIPT_TEXT }]);
    const { result } = await drain(
      wrapStreamFnTextToolCalls(scripted([msg], seen))(model, { ...ctx, tools: [] }, {}),
    );
    expect(result).toBe(msg);
  });
});
