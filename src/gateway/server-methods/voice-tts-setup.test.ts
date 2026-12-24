import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// Isolate state BEFORE any module reads it: voice.json must never touch a real install.
const stateDir = vi.hoisted(() => {
  const nfs = require("node:fs") as typeof import("node:fs");
  const nos = require("node:os") as typeof import("node:os");
  const npath = require("node:path") as typeof import("node:path");
  const d = nfs.mkdtempSync(npath.join(nos.tmpdir(), "tts-setup-"));
  process.env.INFINIBOT_STATE_DIR = d;
  return d;
});

import { resolveVoiceConfigPath } from "../voice/config.js";
import {
  charsForCredits,
  classifyTtsError,
  TTS_PROVIDERS,
  ttsProviderInfo,
  ttsProvidersFor,
} from "../voice/tts-catalog.js";
import { deepgramModelFor } from "../voice/providers/deepgram-tts.js";
import { __setVoiceKeyStoreForTests } from "../voice/voice-keys.js";
import {
  __setTtsSetupFetchForTests,
  __setTtsSynthForTests,
  elevenLabsQuota,
  parseProviderError,
  voiceTtsSetupHandlers,
} from "./voice-tts-setup.js";

const KEY = "sk_test_elevenlabs_0000000000001234";

function withKeys(keys: Record<string, string>) {
  __setVoiceKeyStoreForTests(
    () =>
      ({
        version: 1,
        profiles: Object.fromEntries(
          Object.entries(keys).map(([p, k]) => [
            `${p}:default`,
            { type: "api_key", provider: p, key: k },
          ]),
        ),
      }) as never,
  );
}

async function call(method: string, params: unknown = {}) {
  let out: { ok: boolean; payload: any; err: any } = { ok: false, payload: null, err: null };
  await voiceTtsSetupHandlers[method]!({
    params,
    respond: (ok: boolean, payload?: unknown, err?: unknown) => (out = { ok, payload, err }),
  } as never);
  return out;
}

afterEach(() => {
  __setVoiceKeyStoreForTests(null);
  __setTtsSetupFetchForTests(null);
  __setTtsSynthForTests(null);
});

describe("TTS provider catalog", () => {
  it("ElevenLabs is first and featured with a free-tier badge and verified sources", () => {
    const el = TTS_PROVIDERS[0]!;
    expect(el.id).toBe("elevenlabs");
    expect(el.featured).toBe(true);
    expect(el.free?.badge).toBe("Free tier");
    expect(el.free?.summary).toMatch(/10,000 credits/);
    expect(el.free?.commercialUse).toBe(false);
    expect(el.free?.attribution).toMatch(/elevenlabs\.io/);
    expect(el.sources).toContain("https://elevenlabs.io/pricing");
    expect(el.sources).toContain("https://elevenlabs.io/docs/models");
    expect(el.verifiedAt).toBe("2026-11-07");
  });

  it("ElevenLabs models carry current ids, speed/quality and per-credit cost", () => {
    const ids = ttsProviderInfo("elevenlabs")!.models.map((m) => m.id);
    expect(ids).toEqual([
      "eleven_flash_v2_5",
      "eleven_multilingual_v2",
      "eleven_v3",
      "eleven_flash_v2",
    ]);
    expect(ids).not.toContain("eleven_turbo_v2_5"); // deprecated → Flash
    const flash = ttsProviderInfo("elevenlabs")!.models[0]!;
    expect(flash).toMatchObject({ creditsPerChar: 0.5, speed: "fastest", recommended: true });
    expect(ttsProviderInfo("elevenlabs")!.models[1]!.creditsPerChar).toBe(1);
  });

  it("every keyed provider has a get-a-key link, models and voices", () => {
    for (const p of TTS_PROVIDERS.filter((x) => x.needsKey)) {
      expect(p.keyUrl, p.id).toMatch(/^https:\/\//);
      expect(p.models.length, p.id).toBeGreaterThan(0);
      expect(p.voices.length, p.id).toBeGreaterThan(0);
      expect(p.defaultVoice, p.id).toBeTruthy();
    }
  });

  it("OpenAI models are flagged with their shutdown date", () => {
    expect(ttsProviderInfo("openai")!.models.every((m) => m.deprecated?.includes("2027"))).toBe(
      true,
    );
  });

  it("Kokoro is offered only where local voice runs (desktop), browser voice everywhere", () => {
    expect(ttsProvidersFor({ localSupported: false }).map((p) => p.id)).toEqual([
      "elevenlabs",
      "openai",
      "deepgram",
      "cartesia",
      "browser",
    ]);
    expect(ttsProvidersFor({ localSupported: true }).map((p) => p.id)).toContain("native");
  });

  it("credits → characters per model", () => {
    const flash = ttsProviderInfo("elevenlabs")!.models[0];
    expect(charsForCredits(10_000, flash)).toBe(20_000);
    expect(charsForCredits(10_000, ttsProviderInfo("elevenlabs")!.models[1])).toBe(10_000);
    expect(charsForCredits(-5, flash)).toBe(0);
  });

  it("Deepgram voice ids", () => {
    expect(deepgramModelFor("aura-2-apollo-en")).toBe("aura-2-apollo-en");
    expect(deepgramModelFor("orion")).toBe("aura-2-orion-en");
    expect(deepgramModelFor("bad id!")).toBe("aura-2-thalia-en");
  });
});

describe("TTS errors are clear and never echo the provider body", () => {
  it("bad key", () => {
    const e = classifyTtsError(
      "elevenlabs",
      401,
      `{"detail":{"status":"invalid_api_key","message":"key ${KEY} invalid"}}`,
    );
    expect(e.kind).toBe("bad-key");
    expect(e.message).not.toContain(KEY);
  });
  it("quota exhausted → upgrade link", () => {
    const e = classifyTtsError(
      "elevenlabs",
      401,
      '{"detail":{"status":"quota_exceeded","message":"This request exceeds your quota"}}',
    );
    expect(e).toMatchObject({ kind: "quota", upgradeUrl: "https://elevenlabs.io/pricing/api" });
    expect(classifyTtsError("openai", 429, '{"error":{"code":"insufficient_quota"}}').kind).toBe(
      "quota",
    );
  });
  it("rate limit / voice / outage", () => {
    expect(classifyTtsError("cartesia", 429, "").kind).toBe("rate-limit");
    expect(classifyTtsError("elevenlabs", 404, "voice_not_found").kind).toBe("voice");
    expect(classifyTtsError("deepgram", 503, "").kind).toBe("network");
  });
  it("parses provider error messages", () => {
    expect(parseProviderError(new Error('elevenlabs TTS 401: {"x":1}'))).toEqual({
      status: 401,
      body: '{"x":1}',
    });
    expect(parseProviderError(new Error("fetch failed")).status).toBe(0);
  });
});

describe("voice.tts.* handlers", () => {
  it("catalog marks saved keys masked, never the key itself", async () => {
    withKeys({ elevenlabs: KEY });
    const r = await call("voice.tts.catalog");
    const el = r.payload.providers.find((p: { id: string }) => p.id === "elevenlabs");
    expect(el).toMatchObject({ hasKey: true, masked: "••••1234" });
    expect(JSON.stringify(r.payload)).not.toContain(KEY);
  });

  it("voices: live ElevenLabs list with https previews", async () => {
    withKeys({ elevenlabs: KEY });
    __setTtsSetupFetchForTests((async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.elevenlabs.io/v1/voices");
      expect((init?.headers as Record<string, string>)["xi-api-key"]).toBe(KEY);
      return new Response(
        JSON.stringify({
          voices: [
            {
              voice_id: "v1",
              name: "Ava",
              preview_url: "https://cdn/x.mp3",
              labels: { accent: "American" },
            },
            { voice_id: "v2", name: "Bad", preview_url: "javascript:alert(1)" },
          ],
        }),
      );
    }) as typeof fetch);
    const r = await call("voice.tts.voices", { provider: "elevenlabs" });
    expect(r.payload.live).toBe(true);
    expect(r.payload.voices[0]).toMatchObject({
      id: "v1",
      name: "Ava",
      previewUrl: "https://cdn/x.mp3",
      note: "American",
    });
    expect(r.payload.voices[1].previewUrl).toBeUndefined();
  });

  it("voices without a key: the built-in list", async () => {
    withKeys({});
    const r = await call("voice.tts.voices", { provider: "elevenlabs" });
    expect(r.payload.live).toBe(false);
    expect(r.payload.voices.length).toBeGreaterThan(0);
  });

  it("quota: remaining credits and characters per model", async () => {
    __setTtsSetupFetchForTests(
      (async () =>
        new Response(
          JSON.stringify({
            tier: "free",
            character_count: 2500,
            character_limit: 10000,
            next_character_count_reset_unix: 1796000000,
          }),
        )) as typeof fetch,
    );
    const q = await elevenLabsQuota(KEY);
    expect(q).toMatchObject({ tier: "free", used: 2500, limit: 10000, remaining: 7500 });
    expect(q.charsLeft.find((c) => c.model === "eleven_flash_v2_5")!.chars).toBe(15000);
    expect(q.resetAt).toMatch(/^20\d\d-/);
  });

  it("test: plays a short clip with the chosen voice + model", async () => {
    withKeys({ elevenlabs: KEY });
    let seen: unknown = null;
    __setTtsSynthForTests(async (tts, text) => {
      seen = { tts, text };
      return Buffer.from("ID3fake-mp3");
    });
    const r = await call("voice.tts.test", {
      provider: "elevenlabs",
      voice: "v1",
      model: "eleven_flash_v2_5",
    });
    expect(r.payload).toMatchObject({ ok: true, mime: "audio/mpeg" });
    expect(Buffer.from(r.payload.audioBase64, "base64").toString()).toBe("ID3fake-mp3");
    expect(seen).toMatchObject({
      tts: { provider: "elevenlabs", voice: "v1", model: "eleven_flash_v2_5" },
    });
  });

  it("test: no key → asks for it; quota error → shows remaining quota", async () => {
    withKeys({});
    expect((await call("voice.tts.test", { provider: "elevenlabs" })).payload.error.kind).toBe(
      "bad-key",
    );
    withKeys({ elevenlabs: KEY });
    __setTtsSynthForTests(async () => {
      throw new Error('elevenlabs TTS 401: {"detail":{"status":"quota_exceeded"}}');
    });
    __setTtsSetupFetchForTests(
      (async () =>
        new Response(
          JSON.stringify({ tier: "free", character_count: 10000, character_limit: 10000 }),
        )) as typeof fetch,
    );
    const r = await call("voice.tts.test", { provider: "elevenlabs" });
    expect(r.payload.error.kind).toBe("quota");
    expect(r.payload.quota).toMatchObject({ remaining: 0, limit: 10000 });
  });

  it("setDefault writes voice.json tts {provider, voice, model} and requires a key", async () => {
    withKeys({});
    expect(
      (await call("voice.tts.setDefault", { provider: "elevenlabs", voice: "v1" })).err.code,
    ).toBe("NO_KEY");
    withKeys({ deepgram: "dg_key_00000000000000" });
    const r = await call("voice.tts.setDefault", {
      provider: "deepgram",
      voice: "aura-2-orion-en",
    });
    expect(r.payload.current).toMatchObject({
      provider: "deepgram",
      voice: "aura-2-orion-en",
      model: "aura-2",
    });
    const file = resolveVoiceConfigPath();
    expect(
      file.startsWith(stateDir) || !file.startsWith(path.join(os.homedir(), ".infinibot")),
    ).toBe(true);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.tts).toMatchObject({ provider: "deepgram", voice: "aura-2-orion-en" });
    expect(JSON.stringify(saved)).not.toContain("dg_key");
  });

  it("rejects unknown providers", async () => {
    expect((await call("voice.tts.test", { provider: "evil" })).err.code).toBe("BAD_PROVIDER");
    expect((await call("voice.tts.voices", { provider: "evil" })).err.code).toBe("BAD_PROVIDER");
  });

  it("server STT status reports queue + memory", async () => {
    const r = await call("voice.stt.server.status");
    expect(r.payload).toMatchObject({ concurrency: 1, running: 0 });
    expect(r.payload.gatewayRssMb).toBeGreaterThan(0);
  });
});
