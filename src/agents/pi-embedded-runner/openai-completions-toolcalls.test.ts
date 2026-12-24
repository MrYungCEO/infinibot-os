import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Context, Model } from "@mariozechner/pi-ai";
import { streamSimple } from "@mariozechner/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * What the embedded runner actually sends to an Ollama / ollama-cloud
 * OpenAI-compatible endpoint, and how it parses parallel tool calls back.
 * A local SSE server stands in for Ollama (no network, no billing).
 */

type Chunk = Record<string, unknown>;
let server: Server;
let baseUrl = "";
let lastBody: Record<string, unknown> = {};
let script: Chunk[][] = [];

function delta(d: Record<string, unknown>, finish: string | null = null): Chunk {
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    model: "gpt-oss:120b",
    choices: [{ index: 0, delta: d, finish_reason: finish }],
  };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = JSON.parse(raw);
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const chunk of script.shift() ?? []) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const tools = [
  {
    name: "kanban",
    description: "Kanban board",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list_projects"] },
        query: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "web_fetch",
    description: "Fetch a URL",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
] as unknown as Context["tools"];

function model(provider: string): Model<"openai-completions"> {
  return {
    id: "gpt-oss:120b",
    name: "gpt-oss:120b",
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 131072,
    maxTokens: 8192,
  } as Model<"openai-completions">;
}

async function run(chunks: Chunk[], provider = "ollama-cloud") {
  script = [chunks];
  const ctx: Context = {
    systemPrompt: "sys",
    messages: [{ role: "user", content: "call both", timestamp: 1 }],
    tools,
  };
  const s = streamSimple(model(provider), ctx, { apiKey: "test" });
  for await (const _ of s) {
    // drain
  }
  return await s.result();
}

describe("openai-completions request + parallel tool_calls (Ollama shapes)", () => {
  it("sends every tool as an OpenAI function and leaves tool_choice to the server default (auto)", async () => {
    await run([delta({ content: "ok" }, "stop")]);
    expect(lastBody.stream).toBe(true);
    expect(lastBody.tool_choice).toBeUndefined();
    expect(lastBody.tools).toEqual([
      {
        type: "function",
        function: {
          name: "kanban",
          description: "Kanban board",
          parameters: (tools as Array<{ parameters: unknown }>)[0].parameters,
          strict: false,
        },
      },
      {
        type: "function",
        function: {
          name: "web_fetch",
          description: "Fetch a URL",
          parameters: (tools as Array<{ parameters: unknown }>)[1].parameters,
          strict: false,
        },
      },
    ]);
  });

  it("Ollama style: each call complete in its own chunk (distinct id + index)", async () => {
    const msg = await run([
      delta({
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_0pv5zjkw",
            index: 0,
            type: "function",
            function: {
              name: "kanban",
              arguments: '{"action":"list_projects","query":"infinibot"}',
            },
          },
        ],
      }),
      delta({
        content: "",
        tool_calls: [
          {
            id: "call_hqz6q9kt",
            index: 1,
            type: "function",
            function: { name: "web_fetch", arguments: '{"url":"https://infinibotos.com"}' },
          },
        ],
      }),
      delta({}, "tool_calls"),
    ]);
    expect(msg.stopReason).toBe("toolUse");
    expect(msg.content.filter((c) => c.type === "toolCall")).toMatchObject([
      {
        id: "call_0pv5zjkw",
        name: "kanban",
        arguments: { action: "list_projects", query: "infinibot" },
      },
      { id: "call_hqz6q9kt", name: "web_fetch", arguments: { url: "https://infinibotos.com" } },
    ]);
  });

  it("both calls in ONE delta array", async () => {
    const msg = await run([
      delta({
        tool_calls: [
          {
            id: "call_a",
            index: 0,
            type: "function",
            function: { name: "kanban", arguments: '{"action":"list_projects"}' },
          },
          {
            id: "call_b",
            index: 1,
            type: "function",
            function: { name: "web_fetch", arguments: '{"url":"https://x.y"}' },
          },
        ],
      }),
      delta({}, "tool_calls"),
    ]);
    expect(msg.content.filter((c) => c.type === "toolCall")).toMatchObject([
      { id: "call_a", name: "kanban", arguments: { action: "list_projects" } },
      { id: "call_b", name: "web_fetch", arguments: { url: "https://x.y" } },
    ]);
  });

  it("OpenAI style: arguments streamed in pieces, id only on each call's first chunk", async () => {
    const msg = await run([
      delta({
        tool_calls: [
          { id: "call_a", index: 0, type: "function", function: { name: "kanban", arguments: "" } },
        ],
      }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '{"action":' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '"list_projects"}' } }] }),
      delta({
        tool_calls: [
          {
            id: "call_b",
            index: 1,
            type: "function",
            function: { name: "web_fetch", arguments: "" },
          },
        ],
      }),
      delta({ tool_calls: [{ index: 1, function: { arguments: '{"url":"https://x.y"}' } }] }),
      delta({}, "tool_calls"),
    ]);
    expect(msg.content.filter((c) => c.type === "toolCall")).toMatchObject([
      { id: "call_a", name: "kanban", arguments: { action: "list_projects" } },
      { id: "call_b", name: "web_fetch", arguments: { url: "https://x.y" } },
    ]);
  });

  it("gpt-oss reasoning field + text-only answer keeps stopReason stop (the 10-26 shape)", async () => {
    const msg = await run([
      delta({ reasoning: "We need to call kanban…" }),
      delta({ content: '{\n  "action": "list_projects",\n  "query": "infinibot"\n}' }),
      delta({}, "stop"),
    ]);
    expect(msg.stopReason).toBe("stop");
    expect(msg.content.map((c) => c.type)).toEqual(["thinking", "text"]);
  });
});
