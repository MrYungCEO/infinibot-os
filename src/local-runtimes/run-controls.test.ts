import type { Api, AssistantMessage, Context, Model } from "@mariozechner/pi-ai";
import { AssistantMessageEventStream } from "@mariozechner/pi-ai/dist/utils/event-stream.js";
import { describe, expect, it } from "vitest";
import type { LocalRuntimeSpec } from "./registry.js";
import { wrapStreamFnLocalControls } from "./run-controls.js";
import { createSpeedMeter, type SpeedSample } from "./speed-meter.js";
import { toNativeMessages } from "./ollama-native-stream.js";

const MODEL = { id: "m", api: "openai-completions", provider: "ollama" } as unknown as Model<Api>;
const CTX: Context = {
  systemPrompt: "Base",
  messages: [{ role: "user", content: "hi", timestamp: 1 }],
  tools: [
    {
      name: "get_weather",
      description: "w",
      parameters: { type: "object", properties: {} } as never,
    },
  ],
};
const OLLAMA = {
  id: "ollama",
  label: "Ollama",
  kind: "ollama",
  baseUrl: "http://o:1",
} as LocalRuntimeSpec;
const VLLM = {
  id: "vllm",
  label: "vLLM",
  kind: "systemd",
  engine: "vllm",
  baseUrl: "http://v/v1",
} as LocalRuntimeSpec;

function ndjson(lines: unknown[]): Response {
  return new Response(lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { status: 200 });
}

async function drain(stream: unknown) {
  const events: Array<{ type: string }> = [];
  for await (const e of (await stream) as AsyncIterable<{ type: string }>) events.push(e);
  return events;
}

describe("Ollama native run", () => {
  it("sends settings on /api/chat and reports engine speed", async () => {
    let sent: Record<string, unknown> = {};
    let url = "";
    const fetchImpl = (async (u: string, init: RequestInit) => {
      if (u.endsWith("/api/ps")) return new Response("{}"); // spill check after the turn
      url = u;
      sent = JSON.parse(String(init.body));
      return ndjson([
        { message: { thinking: "hm" } },
        { message: { content: "Hel" } },
        { message: { content: "lo" } },
        {
          message: { tool_calls: [{ function: { name: "get_weather", arguments: { c: "x" } } }] },
        },
        {
          done: true,
          done_reason: "stop",
          message: { content: "" },
          prompt_eval_count: 20,
          prompt_eval_duration: 2e9,
          eval_count: 30,
          eval_duration: 3e9,
          load_duration: 5e8,
        },
      ]);
    }) as unknown as typeof fetch;
    const emitted: SpeedSample[] = [];
    const persisted: unknown[] = [];
    const fn = wrapStreamFnLocalControls({
      spec: OLLAMA,
      settings: {
        load: { contextLength: 16384, keepAlive: "1h" },
        inference: { topK: 5, thinking: "on", systemPrompt: "Extra" },
      },
      runId: "r",
      baseUrl: "http://o:1/v1",
      fetchImpl,
      emit: (_r, _s, d) => emitted.push(d as unknown as SpeedSample),
      persist: (s) => persisted.push(s),
    });
    const stream = fn(MODEL, CTX, { maxTokens: 99, temperature: 0.4 });
    const events = await drain(stream);
    expect(url).toBe("http://o:1/api/chat");
    expect(sent).toMatchObject({
      think: true,
      keep_alive: "1h",
      options: { num_ctx: 16384, top_k: 5, num_predict: 99, temperature: 0.4 },
    });
    expect((sent.messages as Array<{ content: string }>)[0]?.content).toBe("Base\n\nExtra");
    expect(sent.tools).toHaveLength(1);
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["thinking_delta", "text_delta", "toolcall_end", "done"]),
    );
    const final = (await (stream as AssistantMessageEventStream).result()) as AssistantMessage;
    expect(final.stopReason).toBe("toolUse");
    expect(final.usage).toMatchObject({ input: 20, output: 30 });
    expect(final.content.find((c) => c.type === "toolCall")).toMatchObject({
      name: "get_weather",
      arguments: { c: "x" },
    });
    const last = emitted.at(-1)!;
    expect(last).toMatchObject({
      phase: "final",
      source: "engine",
      tokensPerSec: 10,
      promptTokensPerSec: 10,
      outputTokens: 30,
      loadMs: 500,
    });
    expect(persisted).toHaveLength(1);
  });

  it("an HTTP error ends as an error event with no speed claim", async () => {
    const fn = wrapStreamFnLocalControls({
      spec: OLLAMA,
      settings: {},
      runId: "r",
      fetchImpl: (async () => new Response("bad", { status: 500 })) as unknown as typeof fetch,
      emit: () => {
        throw new Error("no sample expected");
      },
      persist: () => undefined,
    });
    const stream = fn(MODEL, CTX, {});
    const events = await drain(stream);
    expect(events.at(-1)?.type).toBe("error");
  });
});

describe("OpenAI-style run", () => {
  it("adds vLLM fields to the payload and labels speed as measured", async () => {
    const payload: Record<string, unknown> = { model: "m" };
    const emitted: SpeedSample[] = [];
    const underlying = ((
      _m: unknown,
      ctx: Context,
      options: { onPayload?: (p: unknown) => void },
    ) => {
      expect(ctx.systemPrompt).toBe("Base");
      options.onPayload?.(payload);
      const out = new AssistantMessageEventStream();
      const partial = {
        usage: { input: 3, output: 9, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: {} },
        stopReason: "stop",
      } as unknown as AssistantMessage;
      setTimeout(() => {
        out.push({ type: "text_delta", contentIndex: 0, delta: "a", partial });
        setTimeout(() => {
          out.push({ type: "text_delta", contentIndex: 0, delta: "b", partial });
          out.push({ type: "done", reason: "stop", message: partial });
          out.end();
        }, 20);
      }, 5);
      return out;
    }) as never;
    const fn = wrapStreamFnLocalControls({
      spec: VLLM,
      settings: { inference: { topK: 5, repeatPenalty: 1.2, thinking: "off" } },
      streamFn: underlying,
      runId: "r",
      emit: (_r, _s, d) => emitted.push(d as unknown as SpeedSample),
      persist: () => undefined,
    });
    await drain(fn(MODEL, CTX, {}));
    expect(payload).toMatchObject({
      top_k: 5,
      repetition_penalty: 1.2,
      chat_template_kwargs: { enable_thinking: false },
    });
    const last = emitted.at(-1)!;
    expect(last).toMatchObject({ phase: "final", source: "measured", outputTokens: 9 });
    expect(last.tokensPerSec).toBeGreaterThan(0);
  });
});

describe("speed meter", () => {
  it("claims no rate from a single chunk", () => {
    let t = 0;
    const samples: SpeedSample[] = [];
    const m = createSpeedMeter({
      runtimeId: "r",
      engine: "vllm",
      model: "x",
      now: () => t,
      emit: (s) => samples.push(s),
    });
    t = 500;
    m.chunk();
    t = 600;
    const f = m.finish({});
    expect(f.ttftMs).toBe(500);
    expect(f.tokensPerSec).toBeUndefined();
  });
  it("live numbers are always labelled measured", () => {
    let t = 0;
    const samples: SpeedSample[] = [];
    const m = createSpeedMeter({
      runtimeId: "r",
      engine: "ollama",
      model: "x",
      now: () => t,
      emit: (s) => samples.push(s),
    });
    for (let i = 1; i <= 6; i += 1) {
      t = i * 200;
      m.chunk();
    }
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every((s) => s.source === "measured" && s.phase === "live")).toBe(true);
    expect(samples.at(-1)?.tokensPerSec).toBe(5);
  });
});

describe("native messages", () => {
  it("maps history: images, tool calls and results", () => {
    const out = toNativeMessages({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "see" },
            { type: "image", data: "QUJD", mimeType: "image/png" },
          ],
          timestamp: 1,
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "t" },
            { type: "text", text: "ok" },
            { type: "toolCall", id: "1", name: "n", arguments: { a: 1 } },
          ],
        } as never,
        {
          role: "toolResult",
          toolCallId: "1",
          toolName: "n",
          content: [{ type: "text", text: "res" }],
          isError: false,
          timestamp: 2,
        },
      ],
    });
    expect(out).toEqual([
      { role: "user", content: "see", images: ["QUJD"] },
      {
        role: "assistant",
        content: "ok",
        thinking: "t",
        tool_calls: [{ function: { name: "n", arguments: { a: 1 } } }],
      },
      { role: "tool", tool_name: "n", content: "res" },
    ]);
  });
});

describe("Basalt run (reasoning_effort + sampling defaults)", () => {
  const BASALT = {
    id: "basalt-qwen4-35b-a3b-nvfp4",
    label: "Basalt",
    kind: "systemd",
    unit: "ib-basalt-qwen4-35b-a3b-nvfp4.service",
    baseUrl: "http://127.0.0.1:8095/v1",
  } as LocalRuntimeSpec;
  const run = async (
    settings: Parameters<typeof wrapStreamFnLocalControls>[0]["settings"],
    thinkLevel: string | undefined,
    initial: Record<string, unknown> = {},
  ) => {
    const payload: Record<string, unknown> = { ...initial };
    const underlying = ((_m: unknown, _c: Context, o: { onPayload?: (p: unknown) => void }) => {
      o.onPayload?.(payload);
      const out = new AssistantMessageEventStream();
      setTimeout(() => {
        out.push({
          type: "done",
          reason: "stop",
          message: { usage: { input: 1, output: 1, cacheRead: 0 }, stopReason: "stop" } as never,
        });
        out.end();
      }, 1);
      return out;
    }) as never;
    const fn = wrapStreamFnLocalControls({
      spec: BASALT,
      settings,
      thinkLevel,
      streamFn: underlying,
      runId: "r",
      emit: () => undefined,
      persist: () => undefined,
    });
    await drain(fn(MODEL, CTX, {}));
    return payload;
  };
  const DEFAULTS = { inference: { temperature: 0.4, topK: 64, topP: 0.95, minP: 0.01 } };

  it("unit name alone marks the engine; sampling defaults go on the wire", async () => {
    const p = await run(DEFAULTS, "high");
    expect(p).toMatchObject({ temperature: 0.4, top_k: 64, top_p: 0.95, min_p: 0.01 });
  });
  it("chat thinking off → reasoning_effort none, never chat_template_kwargs", async () => {
    const p = await run(DEFAULTS, "off", { chat_template_kwargs: { x: 1 } });
    expect(p.reasoning_effort).toBe("none");
    expect(p.chat_template_kwargs).toBeUndefined();
  });
  it("maps minimal/medium (400s on Basalt) to low/high", async () => {
    expect((await run(DEFAULTS, "minimal", { reasoning_effort: "minimal" })).reasoning_effort).toBe(
      "low",
    );
    expect((await run(DEFAULTS, "medium", { reasoning_effort: "medium" })).reasoning_effort).toBe(
      "high",
    );
    expect((await run({ inference: { thinkingLevel: "high" } }, "off")).reasoning_effort).toBe(
      "high",
    );
    expect((await run({ inference: { thinkingLevel: "off" } }, "high")).reasoning_effort).toBe(
      "none",
    );
  });
});
