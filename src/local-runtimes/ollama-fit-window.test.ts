import { describe, expect, it } from "vitest";
import {
  createOllamaNativeStreamFn,
  fitMessagesToWindow,
  type NativeMessage,
} from "./ollama-native-stream.js";

const big = (n: number) => "x".repeat(n);
const sys: NativeMessage = { role: "system", content: big(40_000) }; // ~10.8k tokens
const tools = [
  { type: "function", function: { name: "t", description: big(8_000), parameters: {} } },
];

function longChat(turns: number): NativeMessage[] {
  const out: NativeMessage[] = [sys];
  for (let i = 0; i < turns; i++) {
    out.push({ role: "user", content: `question ${i} ${big(400)}` });
    out.push({
      role: "assistant",
      content: "",
      thinking: big(2_000),
      tool_calls: [{ function: { name: "t", arguments: {} } }],
    });
    out.push({ role: "tool", tool_name: "t", content: big(30_000) });
    out.push({ role: "assistant", content: `answer ${i} ${big(800)}` });
  }
  out.push({ role: "user", content: "latest question" });
  return out;
}

describe("fitting a local request into num_ctx", () => {
  it("leaves a request that fits untouched", () => {
    const msgs = longChat(1);
    const r = fitMessagesToWindow(msgs, tools, 65_536);
    expect(r.error).toBeUndefined();
    expect(r.messages).toEqual(msgs);
    expect(r.info.before).toBe(r.info.after);
  });

  it("a long chat that overflowed 49152 now fits: old tool output trimmed first", () => {
    const msgs = longChat(6); // ~6 × 8.8k tokens of history
    const r = fitMessagesToWindow(msgs, tools, 49_152);
    expect(r.info.before).toBeGreaterThan(49_152);
    expect(r.error).toBeUndefined();
    expect(r.info.after).toBeLessThanOrEqual(49_152 - 4096);
    expect(r.info.trimmedToolResults).toBeGreaterThan(0);
    expect(r.messages[0]?.content.startsWith(sys.content)).toBe(true);
    expect(r.messages.at(-1)).toEqual({ role: "user", content: "latest question" });
    // the original array is not mutated
    expect(msgs[3]?.content.length).toBe(30_000);
  });

  it("drops the oldest whole turns when trimming isn't enough, and says so", () => {
    const msgs = longChat(60);
    const r = fitMessagesToWindow(msgs, tools, 32_768);
    expect(r.error).toBeUndefined();
    expect(r.info.droppedMessages).toBeGreaterThan(0);
    expect(r.info.droppedMessages % 4).toBe(0); // whole turns only
    expect(r.messages[1]?.role).toBe("user"); // never starts on an orphan tool result
    expect(r.messages[0]?.content).toContain("earlier messages of this chat were left out");
    expect(r.messages.at(-1)?.content).toBe("latest question");
  });

  it("trims the current turn's tool output when that is what overflows", () => {
    const msgs: NativeMessage[] = [
      sys,
      { role: "user", content: "read the log" },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "t", arguments: {} } }] },
      { role: "tool", tool_name: "t", content: big(400_000) },
    ];
    const r = fitMessagesToWindow(msgs, tools, 65_536);
    expect(r.error).toBeUndefined();
    expect(r.messages[3]?.content).toContain("left out to fit the local context window");
  });

  it("fails with sizes only when the fixed prompt alone is too big", () => {
    const r = fitMessagesToWindow(
      [
        { role: "system", content: big(300_000) },
        { role: "user", content: "hi" },
      ],
      tools,
      49_152,
    );
    expect(r.error).toMatch(
      /context length exceeded \(local window\): prompt needs about \d+ tokens \(fixed part \d+: system \d+, tools \d+\) but num_ctx is 49152/,
    );
    expect(r.info.fixed).toBeGreaterThan(49_152);
  });
});

describe("native stream uses the fit", () => {
  it("sends the fitted body instead of throwing, and reports the fit", async () => {
    let sent: { messages: NativeMessage[] } | undefined;
    const fits: number[] = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      const lines = [
        JSON.stringify({ message: { content: "ok" }, done: false }),
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 30_000,
          eval_count: 1,
        }),
      ].join("\n");
      return new Response(lines, { status: 200 });
    }) as unknown as typeof fetch;
    const fn = createOllamaNativeStreamFn({
      baseUrl: "http://x",
      options: { num_ctx: 49_152 },
      think: false,
      fetchImpl,
      onFit: (f) => fits.push(f.after),
    });
    const msgs = longChat(6);
    const context = {
      systemPrompt: msgs[0]!.content,
      messages: msgs.slice(1).map((m) =>
        m.role === "tool"
          ? {
              role: "toolResult",
              toolCallId: "1",
              toolName: "t",
              content: [{ type: "text", text: m.content }],
              isError: false,
              timestamp: 0,
            }
          : m.role === "assistant"
            ? {
                role: "assistant",
                content: [{ type: "text", text: m.content }],
                api: "x",
                provider: "ollama",
                model: "m",
                usage: {},
                stopReason: "stop",
                timestamp: 0,
              }
            : { role: "user", content: m.content, timestamp: 0 },
      ),
      tools: [{ name: "t", description: big(8_000), parameters: {} }],
    };
    const stream = fn({ id: "m", api: "x", provider: "ollama" } as never, context as never, {});
    const events: string[] = [];
    for await (const ev of stream as unknown as AsyncIterable<{ type: string }>)
      events.push(ev.type);
    expect(events).toContain("done");
    // usage reports the unfitted size so threshold compaction runs after the turn
    const done = await (
      stream as unknown as { result: () => Promise<{ usage: { input: number } }> }
    ).result();
    // over the compaction threshold, never over the window (pi would call a
    // good reply a silent overflow and retry it)
    expect(done.usage.input).toBe(49_151);
    const { isContextOverflow } = await import("@mariozechner/pi-ai");
    expect(isContextOverflow(done as never, 49_152)).toBe(false);
    expect(done.usage.input).toBeGreaterThan(49_152 - 4096);
    expect(events).not.toContain("error");
    expect(fits.length).toBe(1);
    expect(sent?.messages.at(-1)?.content).toBe("latest question");
  });
});
