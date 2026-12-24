import { describe, expect, it, vi } from "vitest";

import { validateCloudVoiceKey, validationRequest } from "./validate.js";

const SECRET = "sk-test-SECRET-123456";

describe("validateCloudVoiceKey (free listing endpoints only)", () => {
  it.each([
    ["openai", "https://api.openai.com/v1/models"],
    ["elevenlabs", "https://api.elevenlabs.io/v1/voices"],
    ["groq", "https://api.groq.com/openai/v1/models"],
    ["deepgram", "https://api.deepgram.com/v1/projects"],
    ["cartesia", "https://api.cartesia.ai/voices?limit=1"],
  ] as const)("%s → GET %s", async (provider, url) => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const r = await validateCloudVoiceKey(provider, SECRET, fetchImpl as unknown as typeof fetch);
    expect(r.ok).toBe(true);
    const [calledUrl, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    expect(calledUrl).toBe(url);
    // A GET with no body: listing endpoints never bill.
    expect(init.method ?? "GET").toBe("GET");
    expect(init.body).toBeUndefined();
    expect(JSON.stringify(init.headers)).toContain(SECRET);
    expect(r.message).not.toContain(SECRET);
  });

  it("rejected key → ok:false with a plain message, key never echoed", async () => {
    const r = await validateCloudVoiceKey(
      "deepgram",
      SECRET,
      (async () => new Response("bad", { status: 401 })) as unknown as typeof fetch,
    );
    expect(r).toEqual({
      ok: false,
      message: expect.stringContaining("Deepgram rejected the key (401)"),
    });
    expect(r.message).not.toContain(SECRET);
  });

  it("rate limited still means the key is accepted", async () => {
    const r = await validateCloudVoiceKey(
      "groq",
      SECRET,
      (async () => new Response("", { status: 429 })) as unknown as typeof fetch,
    );
    expect(r.ok).toBe(true);
  });

  it("empty key and network errors", async () => {
    expect((await validateCloudVoiceKey("openai", "  ")).ok).toBe(false);
    const r = await validateCloudVoiceKey("cartesia", SECRET, (async () => {
      throw new Error("ENOTFOUND");
    }) as unknown as typeof fetch);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("could not reach Cartesia");
  });

  it("uses each provider's auth header", () => {
    expect(validationRequest("deepgram", "k").headers.Authorization).toBe("Token k");
    expect(validationRequest("cartesia", "k").headers["X-API-Key"]).toBe("k");
    expect(validationRequest("elevenlabs", "k").headers["xi-api-key"]).toBe("k");
  });
});
