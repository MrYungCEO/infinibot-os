/**
 * /api/voice/tts with Chatterbox selected: the gateway waits for the first
 * AUDIO bytes (not just headers or a WAV header), races Kokoro once
 * Chatterbox is past the first-audio budget (first audio wins, the loser is
 * cancelled), never hangs on a stalled engine, pins a reply to Kokoro on
 * request, and cancels the upstream synthesis when the listener goes away.
 *
 * "Forced slow" = the fake Chatterbox server below delays its first audio by
 * cbDelayMs; budgets are shrunk via env (first 300 ms, later 2000 ms, upstream
 * cap 1500 ms) so the branch is exercised without a real outage.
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

vi.mock("../config/config.js", () => ({
  loadConfig: () => ({
    voice: { provider: "native", native: { tts: "chatterbox" } },
    messages: { tts: { chatterbox: { baseUrl: urls.chatterbox } } },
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

describe("/api/voice/tts — Chatterbox first-audio budget + Kokoro race", () => {
  it("streams Chatterbox and reports the real first-audio time (not header time)", async () => {
    cbDelayMs = 80;
    const { res, text } = await tts({ input: "Sure, I can help.", first: true });
    expect(res.status).toBe(200);
    expect(text).toBe(WAV_HDR + "CBAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("chatterbox");
    expect(Number(res.headers.get("x-tts-first-audio-ms"))).toBeGreaterThanOrEqual(70);
    expect(res.headers.get("access-control-expose-headers")).toContain("X-TTS-Engine");
    expect(kokoroRequests).toHaveLength(0);
  });

  it("forced slow: first audio misses the 300 ms budget → Kokoro races it, Kokoro wins, Chatterbox is cancelled", async () => {
    cbDelayMs = 1200;
    kokoroDelayMs = 100;
    const { res, text, ms } = await tts({ input: "Sure, I can help.", first: true });
    expect(text).toBe(WAV_HDR + "KOKOROAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("kokoro-fallback");
    // budget (300) + Kokoro (100), not Chatterbox's 1200
    expect(ms).toBeLessThan(900);
    expect(Number(res.headers.get("x-tts-first-audio-ms"))).toBeGreaterThanOrEqual(390);
    await settle();
    expect(cbRequests[0].closedEarly).toBe(true);
    expect(kokoroRequests).toHaveLength(1);
  });

  it("forced slow but Kokoro slower: Chatterbox still wins the race (late), Kokoro is cancelled", async () => {
    // The real Kokoro here is a CPU image (~1.8 s per line idle): cancelling
    // Chatterbox at the budget would make the line slower, so it keeps running.
    cbDelayMs = 500;
    kokoroDelayMs = 1000;
    const { res, text, ms } = await tts({ input: "Sure, I can help.", first: true });
    expect(text).toBe(WAV_HDR + "CBAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("chatterbox-late");
    expect(ms).toBeLessThan(900);
    await settle();
    expect(kokoroRequests).toHaveLength(1);
    expect(kokoroRequests[0].closedEarly).toBe(true);
  });

  it("Kokoro beating Chatterbox twice in a row on first pieces trips the breaker (next piece goes straight to Kokoro)", async () => {
    cbDelayMs = 1200;
    kokoroDelayMs = 50;
    await tts({ input: "One.", first: true });
    await tts({ input: "Two.", first: true });
    cbRequests.length = 0;
    const { res, ms } = await tts({ input: "Three.", first: true });
    expect(res.headers.get("x-tts-engine")).toBe("kokoro-fallback");
    expect(cbRequests).toHaveLength(0);
    expect(ms).toBeLessThan(300);
  });

  it("a stalled Kokoro in the race never hangs the call: Chatterbox audio still wins", async () => {
    cbDelayMs = 700;
    kokoroStall = true;
    const { res, text } = await tts({ input: "Sure, I can help.", first: true });
    expect(text).toBe(WAV_HDR + "CBAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("chatterbox-late");
  });

  it("both engines stalled: 504 at the upstream cap (the browser voice covers it), never a hang", async () => {
    cbDelayMs = 60_000;
    kokoroStall = true;
    const { res, ms } = await tts({ input: "Sure, I can help.", first: true });
    expect(res.status).toBe(504);
    expect(ms).toBeLessThan(2500);
    await settle();
    expect(cbRequests[0].closedEarly).toBe(true);
    expect(kokoroRequests[0].closedEarly).toBe(true);
  });

  it("later pieces get the longer budget (prefetched while earlier pieces play)", async () => {
    cbDelayMs = 600;
    const { res, text } = await tts({ input: "Your calendar is clear this afternoon." });
    expect(text).toBe(WAV_HDR + "CBAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("chatterbox");
    expect(kokoroRequests).toHaveLength(0);
  });

  it('engine:"kokoro" pins the piece to Kokoro (no voice switch mid-reply)', async () => {
    const { res, text } = await tts({ input: "I also sent it.", engine: "kokoro" });
    expect(text).toBe(WAV_HDR + "KOKOROAUDIO");
    expect(res.headers.get("x-tts-engine")).toBe("kokoro");
    expect(cbRequests).toHaveLength(0);
  });

  it("a pinned Kokoro piece that stalls mid-body ends with an error at the cap instead of hanging", async () => {
    kokoroStall = true;
    const { text, ms } = await tts({ input: "I also sent it.", engine: "kokoro" });
    expect(text.startsWith("ERR:") || text === WAV_HDR).toBe(true);
    expect(ms).toBeLessThan(2500);
  });

  it("cancels the upstream synthesis when the listener hangs up / barges in", async () => {
    cbDelayMs = 1000;
    const ctl = new AbortController();
    const p = fetch(`${gatewayUrl}/api/voice/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "A long answer nobody will hear.", response_format: "wav" }),
      signal: ctl.signal,
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 150));
    ctl.abort();
    await p;
    await new Promise((r) => setTimeout(r, 100));
    expect(cbRequests[0].closedEarly).toBe(true);
    expect(kokoroRequests).toHaveLength(0);
  });
});
