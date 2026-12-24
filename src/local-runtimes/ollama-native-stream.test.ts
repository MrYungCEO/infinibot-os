import { describe, expect, it } from "vitest";
import type { Context, Model, Api } from "@mariozechner/pi-ai";
import {
  createOllamaNativeStreamFn,
  promptOverflowMessage,
  promptWasCut,
} from "./ollama-native-stream.js";
import { isContextOverflowError } from "../agents/pi-embedded-helpers/error-classify.js";

const model = { id: "m", api: "openai-completions", provider: "ollama" } as Model<Api>;

function reply(chunks: object[]): typeof fetch {
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(chunks.map((j) => JSON.stringify(j)).join("\n") + "\n"));
      c.close();
    },
  });
  return (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

const context = (text: string): Context => ({
  systemPrompt: text,
  messages: [{ role: "user", content: "hi", timestamp: 0 }],
});

describe("Ollama prompt cut detection", () => {
  it("matches the measured numbers", () => {
    // Real prompt, measured: 33320 kept at num_ctx 33400, cut to 16502 at 33000.
    expect(promptWasCut(33_400, 16_502, 33_000)).toBe(true);
    expect(promptWasCut(33_400, 33_320, 33_400)).toBe(false);
  });

  it("does not fire on a small prompt, or without a known num_ctx", () => {
    expect(promptWasCut(200, 180, 65_536)).toBe(false);
    expect(promptWasCut(40_000, 16_000, undefined)).toBe(false);
    expect(promptOverflowMessage(40_000, undefined)).toBeNull();
    expect(promptOverflowMessage(33_000, 33_400)).toBeNull();
  });

  it("refuses an oversized prompt before sending, as an overflow the runner compacts", async () => {
    let called = false;
    const stream = createOllamaNativeStreamFn({
      baseUrl: "http://x",
      options: { num_ctx: 4096 },
      think: false,
      fetchImpl: (async () => {
        called = true;
        return new Response("");
      }) as unknown as typeof fetch,
    });
    const message = await (await stream(model, context("y".repeat(40_000)), {})).result();
    expect(called).toBe(false);
    expect(message.stopReason).toBe("error");
    expect(isContextOverflowError(message.errorMessage ?? "")).toBe(true);
  });

  it("turns a silent cut into an overflow error", async () => {
    const stream = createOllamaNativeStreamFn({
      baseUrl: "http://x",
      options: { num_ctx: 40_000 },
      think: false,
      fetchImpl: reply([
        { message: { content: "ok" } },
        { done: true, done_reason: "stop", prompt_eval_count: 20_002, eval_count: 2 },
      ]),
    });
    const message = await (await stream(model, context("y".repeat(140_000)), {})).result();
    expect(message.stopReason).toBe("error");
    expect(isContextOverflowError(message.errorMessage ?? "")).toBe(true);
  });

  it("does not count image bytes as prompt tokens", async () => {
    const stream = createOllamaNativeStreamFn({
      baseUrl: "http://x",
      options: { num_ctx: 4096 },
      think: false,
      fetchImpl: reply([{ done: true, done_reason: "stop", prompt_eval_count: 30, eval_count: 1 }]),
    });
    const ctx: Context = {
      messages: [
        {
          role: "user",
          content: [{ type: "image", data: "z".repeat(500_000), mimeType: "image/png" }],
          timestamp: 0,
        },
      ],
    };
    const message = await (await stream(model, ctx, {})).result();
    expect(message.stopReason).toBe("stop");
  });
});

describe("thinking off on llama.cpp", () => {
  it("sends the template switch for llama providers", async () => {
    const { wrapStreamFnThinkingOff } =
      await import("../agents/pi-embedded-runner/local-thinking.js");
    let sent: Record<string, unknown> = {};
    const wrapped = wrapStreamFnThinkingOff({
      provider: "llamacpp",
      local: true,
      streamFn: ((_m: unknown, _c: unknown, o: { onPayload?: (p: unknown) => void }) => {
        sent = {};
        o.onPayload?.(sent);
        return undefined as never;
      }) as never,
    });
    wrapped?.(model, context("x"), {});
    expect(sent.chat_template_kwargs).toEqual({ enable_thinking: false });
  });
});
