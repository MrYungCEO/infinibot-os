import { describe, expect, it } from "vitest";
import { createVisionClient, type VisionGate } from "./engines.js";

describe("OCR vision load profile", () => {
  const run = async (gate?: VisionGate) => {
    const bodies: Array<{ options?: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "vis:latest" }] }));
      }
      if (String(url).endsWith("/api/show")) {
        return new Response(JSON.stringify({ capabilities: ["vision"] }));
      }
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ message: { content: "ok" } }));
    }) as unknown as typeof fetch;
    const client = createVisionClient(
      { ollamaUrl: "http://127.0.0.1:11434", vlMode: "auto", vlModel: "vis:latest" } as never,
      fetchImpl,
      gate,
    );
    return { client, bodies };
  };

  it("sends the saved profile so it never reloads the model behind chat", async () => {
    const { client, bodies } = await run({
      acquire: async () => ({ release: () => undefined }),
      loadOptions: () => ({ num_ctx: 16384, num_batch: 256 }),
    } as unknown as VisionGate);
    expect(client).toBeTruthy();
    const fs = await import("node:fs");
    const img = "/tmp/llmc-ocr-test.png";
    fs.writeFileSync(img, "x");
    await client!.ask({ images: [img], prompt: "read", timeoutMs: 1000 });
    const chat = bodies.find((b) => b.options);
    expect(chat?.options).toMatchObject({ num_ctx: 16384, num_batch: 256 });
  });
});
