import { existsSync, readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InfinibotConfig } from "../config/config.js";
import { TtsConfigSchema } from "../config/zod-schema.core.js";
import { VoiceNativeTtsProviderSchema } from "../voice/schema.js";
import {
  CHATTERBOX_BREAKER_MS,
  DEFAULT_CHATTERBOX_BASE_URL,
  chatterboxBreakerOpen,
  chatterboxTTS,
  isChatterboxNativeEngine,
  resetChatterboxBreaker,
  resolveChatterboxConfig,
} from "./chatterbox.js";
import { resolveTtsConfig, resolveTtsProviderOrder, textToSpeech } from "./tts.js";

const okAudio = (bytes: string, url?: string) =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "audio/mpeg" }),
    arrayBuffer: async () => new TextEncoder().encode(bytes).buffer,
    text: async () => "",
    url,
  }) as unknown as Response;

function cfgWith(native: string | undefined, tts: Record<string, unknown> = {}): InfinibotConfig {
  return {
    messages: { tts: { prefsPath: path.join(prefsDir, "tts.json"), ...tts } },
    ...(native ? { voice: { provider: "native", native: { tts: native } } } : {}),
  } as unknown as InfinibotConfig;
}

let prefsDir = "";
const originalFetch = globalThis.fetch;

beforeEach(() => {
  prefsDir = mkdtempSync(path.join(tmpdir(), "cb-prefs-"));
  resetChatterboxBreaker();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

describe("chatterbox config", () => {
  it("defaults to a natural, conversational setup on 127.0.0.1:8893", () => {
    const c = resolveChatterboxConfig(undefined, {});
    expect(c.baseUrl).toBe(DEFAULT_CHATTERBOX_BASE_URL);
    expect(c.voice).toBe("default");
    expect(c.exaggeration).toBe(0.5);
    expect(c.cfgWeight).toBe(0.5);
    expect(c.temperature).toBe(0.8);
  });

  it("honours config, env and clamps out-of-range values to defaults", () => {
    expect(
      resolveChatterboxConfig(undefined, { CHATTERBOX_API_URL: "http://gpu:9000/" }).baseUrl,
    ).toBe("http://gpu:9000");
    const c = resolveChatterboxConfig({ voice: "owner", exaggeration: 9, cfgWeight: 0.3 }, {});
    expect(c.voice).toBe("owner");
    expect(c.exaggeration).toBe(0.5);
    expect(c.cfgWeight).toBe(0.3);
  });

  it("schemas accept the new engine/provider", () => {
    expect(VoiceNativeTtsProviderSchema.parse("chatterbox")).toBe("chatterbox");
    expect(
      TtsConfigSchema.parse({
        provider: "chatterbox",
        chatterbox: { voice: "default", exaggeration: 0.4 },
      }),
    ).toMatchObject({ provider: "chatterbox" });
    expect(() => TtsConfigSchema.parse({ chatterbox: { bogus: 1 } })).toThrow();
  });

  it("voice.native.tts = chatterbox selects it unless messages.tts.provider pins another", () => {
    expect(isChatterboxNativeEngine(cfgWith("chatterbox"))).toBe(true);
    expect(resolveTtsConfig(cfgWith("chatterbox")).provider).toBe("chatterbox");
    expect(resolveTtsConfig(cfgWith("kokoro")).provider).toBe("edge");
    expect(resolveTtsConfig(cfgWith("chatterbox", { provider: "kokoro" })).provider).toBe("kokoro");
  });

  it("falls back to kokoro first, and is never an implicit fallback itself", () => {
    expect(resolveTtsProviderOrder("chatterbox").slice(0, 2)).toEqual(["chatterbox", "kokoro"]);
    expect(resolveTtsProviderOrder("openai")).not.toContain("chatterbox");
    expect(resolveTtsProviderOrder("kokoro")).not.toContain("chatterbox");
  });
});

describe("chatterbox client + breaker", () => {
  it("posts an OpenAI-compatible body with the chatterbox knobs", async () => {
    const fetchMock = vi.fn(async () => okAudio("AUDIO"));
    const buf = await chatterboxTTS({
      text: "hi",
      config: resolveChatterboxConfig({ exaggeration: 0.6 }, {}),
      responseFormat: "mp3",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(buf.toString()).toBe("AUDIO");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_CHATTERBOX_BASE_URL}/v1/audio/speech`);
    expect(JSON.parse(String(init.body))).toMatchObject({
      input: "hi",
      voice: "default",
      response_format: "mp3",
      exaggeration: 0.6,
      cfg_weight: 0.5,
    });
  });

  it("opens the breaker on failure and closes it after the cool-down", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    });
    const config = resolveChatterboxConfig(undefined, {});
    await expect(
      chatterboxTTS({
        text: "x",
        config,
        responseFormat: "mp3",
        fetchImpl: down as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/ECONNREFUSED/);
    expect(chatterboxBreakerOpen()).toBe(true);
    // While open, no request is even attempted.
    const up = vi.fn(async () => okAudio("A"));
    await expect(
      chatterboxTTS({
        text: "x",
        config,
        responseFormat: "mp3",
        fetchImpl: up as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/skipped/);
    expect(up).not.toHaveBeenCalled();
    expect(chatterboxBreakerOpen(Date.now() + CHATTERBOX_BREAKER_MS + 1)).toBe(false);
  });

  it("treats a 503 (no VRAM) as unavailable", async () => {
    const busy = vi.fn(
      async () =>
        ({
          ok: false,
          status: 503,
          text: async () => "not enough free VRAM",
        }) as unknown as Response,
    );
    await expect(
      chatterboxTTS({
        text: "x",
        config: resolveChatterboxConfig(undefined, {}),
        responseFormat: "mp3",
        fetchImpl: busy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/503.*VRAM/);
    expect(chatterboxBreakerOpen()).toBe(true);
  });
});

describe("textToSpeech with chatterbox", () => {
  it("uses chatterbox when it answers", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes(":8893") ? okAudio("CHATTERBOX") : okAudio("KOKORO"),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const r = await textToSpeech({ text: "Hello there.", cfg: cfgWith("chatterbox") });
    expect(r.success).toBe(true);
    expect(r.provider).toBe("chatterbox");
    expect(r.audioPath && existsSync(r.audioPath)).toBe(true);
    expect(readFileSync(r.audioPath!, "utf8")).toBe("CHATTERBOX");
  });

  it("falls back to kokoro when chatterbox is down", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes(":8893")) throw new TypeError("fetch failed: ECONNREFUSED");
      return okAudio("KOKORO");
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const r = await textToSpeech({ text: "Hello there.", cfg: cfgWith("chatterbox") });
    expect(r.success).toBe(true);
    expect(r.provider).toBe("kokoro");
    expect(readFileSync(r.audioPath!, "utf8")).toBe("KOKORO");
  });

  it("falls back to kokoro when chatterbox is slower than its timeout", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes(":8893")) {
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
          );
        });
      }
      return okAudio("KOKORO");
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const r = await textToSpeech({
      text: "Hello there.",
      cfg: cfgWith("chatterbox", { chatterbox: { timeoutMs: 1000 } }),
    });
    expect(r.provider).toBe("kokoro");
    expect(chatterboxBreakerOpen()).toBe(true);
  });
});
