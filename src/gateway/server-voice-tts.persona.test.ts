/**
 * /api/voice/tts for a call that names its agent: the active persona (Funny
 * Sidekick) speaks with the USER's voice, not the preset's; only "Custom
 * voice for this persona" changes it; Kokoro still covers a Chatterbox outage
 * with the voice matching the user's.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.INFINIBOT_VOICE_FIRST_AUDIO_BUDGET_MS = "300";
  process.env.INFINIBOT_VOICE_LATER_AUDIO_BUDGET_MS = "2000";
  process.env.INFINIBOT_VOICE_TTS_UPSTREAM_TIMEOUT_MS = "1500";
});

const urls = vi.hoisted(() => ({ chatterbox: "", kokoro: "" }));

const state = vi.hoisted(() => ({ sidekick: {} as Record<string, unknown> }));

vi.mock("../config/config.js", () => ({
  loadConfig: () => ({
    voice: { provider: "native", native: { tts: "chatterbox", ttsVoice: "jarvis-bm_george" } },
    messages: { tts: { chatterbox: { baseUrl: urls.chatterbox, voice: "jarvis-bm_george" } } },
    agents: {
      list: [
        {
          id: "infinibot-manager",
          voice: {
            activePersonaId: "sidekick",
            personas: [
              {
                id: "sidekick",
                name: "Funny Sidekick",
                presetId: "sidekick",
                card: "Playful sidekick.",
                style: {
                  casual: 80,
                  humor: 80,
                  chatty: 40,
                  slang: 20,
                  pacing: "quick",
                  sentenceLength: "short",
                },
                rules: [],
                catchphrases: [],
                avoid: [],
                tone: "funny",
                ...state.sidekick,
              },
            ],
          },
        },
      ],
    },
  }),
}));
vi.mock("./voice/runtime-status.js", () => ({
  resolveTtsRoute: () => ({
    kind: "docker",
    provider: "kokoro",
    endpoint: urls.kokoro,
    error: null,
    cfg: null,
  }),
}));
vi.mock("./server-voice-urls.js", () => ({
  resolveReachableVoiceUrl: async () => ({
    url: urls.kokoro,
    fellBack: false,
    preferred: "local",
    node: "local",
  }),
  probeVoiceService: async () => true,
}));
vi.mock("./voice/config.js", () => ({ loadVoiceConfig: () => null }));
vi.mock("./voice/providers/registry.js", () => ({
  createTtsProvider: () => {
    throw new Error("not used");
  },
  VoiceConfigError: class extends Error {},
}));

import { resetChatterboxBreaker } from "../tts/chatterbox.js";
import { handleVoiceTtsRequest } from "./server-voice-tts.js";

type Req = { body: Record<string, unknown>; closedEarly: boolean };

// A streamed WAV: the 44-byte RIFF header goes out at once, audio later.
const WAV_HDR = "RIFF" + "h".repeat(40);
let cbDelayMs = 50;
let kokoroDelayMs = 0;
/** Kokoro sends its header, then never any audio (a stuck CPU container). */
let kokoroStall = false;
const cbRequests: Req[] = [];
const kokoroRequests: Req[] = [];
let chatterbox: http.Server;
let kokoro: http.Server;
let gateway: http.Server;
let gatewayUrl = "";

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

function fakeEngine(log: Req[], audio: string, delay: () => number, stall: () => boolean) {
  return http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const entry: Req = { body: JSON.parse(raw || "{}"), closedEarly: false };
      log.push(entry);
      // Like the real servers: headers + WAV header at once, audio after synthesis.
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.write(WAV_HDR);
      const t = stall() ? undefined : setTimeout(() => res.end(audio), delay());
      res.on("close", () => {
        if (!res.writableFinished) {
          entry.closedEarly = true;
          clearTimeout(t);
        }
      });
    });
  });
}

beforeAll(async () => {
  chatterbox = fakeEngine(
    cbRequests,
    "CBAUDIO",
    () => cbDelayMs,
    () => false,
  );
  kokoro = fakeEngine(
    kokoroRequests,
    "KOKOROAUDIO",
    () => kokoroDelayMs,
    () => kokoroStall,
  );
  gateway = http.createServer((req, res) => void handleVoiceTtsRequest(req, res));
  urls.chatterbox = await listen(chatterbox);
  urls.kokoro = await listen(kokoro);
  gatewayUrl = await listen(gateway);
});

afterAll(async () => {
  for (const s of [chatterbox, kokoro, gateway]) s.closeAllConnections();
  await Promise.all([chatterbox, kokoro, gateway].map((s) => new Promise((r) => s.close(r))));
});

beforeEach(() => {
  cbRequests.length = 0;
  kokoroRequests.length = 0;
  cbDelayMs = 50;
  kokoroDelayMs = 0;
  kokoroStall = false;
  resetChatterboxBreaker();
});

async function tts(body: Record<string, unknown>, init: RequestInit = {}) {
  const started = Date.now();
  const res = await fetch(`${gatewayUrl}/api/voice/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Voice-Turn": "tTEST", "X-Voice-Seq": "0" },
    body: JSON.stringify({ response_format: "wav", ...body }),
    ...init,
  });
  const text = await res.text().catch((err: Error) => `ERR:${err.message}`);
  return { res, text, ms: Date.now() - started };
}

const settle = () => new Promise((r) => setTimeout(r, 60));

describe("/api/voice/tts — persona never overrides the user's voice", () => {
  it("Funny Sidekick (legacy seeded sidekick-bella) speaks with jarvis-bm_george", async () => {
    state.sidekick = { tts: { engine: "chatterbox", voice: "sidekick-bella", speed: 1.1 } };
    const { res, text } = await tts({
      input: "Ha, done.",
      agentId: "infinibot-manager",
      first: true,
    });
    expect(res.status).toBe(200);
    expect(text).toBe(WAV_HDR + "CBAUDIO");
    expect(cbRequests[0].body.voice).toBe("jarvis-bm_george");
    expect(cbRequests[0].body.speed).not.toBe(1.1); // no persona speed either
  });

  it("voiceMode user with a remembered pick still speaks with the user's voice", async () => {
    state.sidekick = { voiceMode: "user", tts: { engine: "chatterbox", voice: "sidekick-bella" } };
    await tts({ input: "Ha, done.", agentId: "infinibot-manager" });
    expect(cbRequests[0].body.voice).toBe("jarvis-bm_george");
  });

  it("custom override: the persona's own voice speaks", async () => {
    state.sidekick = {
      voiceMode: "custom",
      tts: { engine: "chatterbox", voice: "sidekick-bella" },
    };
    await tts({ input: "Ha, done.", agentId: "infinibot-manager" });
    expect(cbRequests[0].body.voice).toBe("sidekick-bella");
  });

  it("Chatterbox slow/down: Kokoro covers it with the matching male voice (bm_george)", async () => {
    state.sidekick = {};
    cbDelayMs = 1200;
    const { text } = await tts({ input: "Ha, done.", agentId: "infinibot-manager", first: true });
    expect(text).toBe(WAV_HDR + "KOKOROAUDIO");
    expect(kokoroRequests[0].body.voice).toBe("bm_george");
  });
});
