import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { IDLE_CALL, callInProgress, callReducer, latencyP50, requestVoiceCall, takeVoiceIntent } from "./console-state";

const here = dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(join(here, f), "utf8");

describe("Voice page call state", () => {
  it("call-active: start → started → media connected → live; end → ended", () => {
    let c = callReducer(IDLE_CALL, { type: "start", agentId: "main" });
    expect(c.phase).toBe("starting");
    c = callReducer(c, { type: "started", room: "voice-call-1", mode: "device", startedAt: "2026-09-30T10:00:00Z" });
    expect(c.phase).toBe("connecting");
    c = callReducer(c, { type: "media", media: "connected" });
    expect(c.phase).toBe("active");
    expect(c.room).toBe("voice-call-1");
    c = callReducer(c, { type: "status", live: true, participants: 1 });
    c = callReducer(c, { type: "transcript", line: { id: "a", who: "you", text: "hi", final: false, at: 1 } });
    c = callReducer(c, { type: "transcript", line: { id: "a", who: "you", text: "hi there", final: true, at: 1 } });
    expect(c.transcript).toHaveLength(1);
    expect(c.transcript[0].text).toBe("hi there");
    c = callReducer(c, { type: "latency", sample: { at: 1, totalMs: 900, sttToLlmMs: 300, llmToTtsMs: 200 } });
    c = callReducer(c, { type: "latency", sample: { at: 2, totalMs: 700, sttToLlmMs: 250, llmToTtsMs: null } });
    expect(latencyP50(c.latency)).toBe(800);
    expect(latencyP50(c.latency, "llmToTtsMs")).toBe(200);
    expect(callInProgress(c)).toBe(true);
    c = callReducer(c, { type: "end" });
    expect(c.phase).toBe("ending");
    c = callReducer(c, { type: "ended" });
    expect(c.phase).toBe("ended");
    expect(callInProgress(c)).toBe(false);
    // A new call can start after the last one ended.
    expect(callReducer(c, { type: "start", agentId: "main" }).phase).toBe("starting");
  });

  it("wake-word intents are one-shot and expire", () => {
    const store = new Map<string, string>();
    const storage = {
      setItem: (k: string, v: string) => void store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => void store.delete(k),
    };
    requestVoiceCall({ agentId: "coder", source: "agent-wake" }, storage);
    expect(takeVoiceIntent(storage)?.agentId).toBe("coder");
    expect(takeVoiceIntent(storage)).toBeNull();
    requestVoiceCall({ source: "live-action-wake" }, storage);
    expect(takeVoiceIntent(storage, Date.now() + 120_000)).toBeNull();
  });

  it("a call intent from a chat carries that chat's sessionKey to the Voice page", () => {
    const store = new Map<string, string>();
    const storage = {
      setItem: (k: string, v: string) => void store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => void store.delete(k),
    };
    requestVoiceCall({ sessionKey: "agent:ops:webchat:abc", source: "project-voice" }, storage);
    expect(takeVoiceIntent(storage)).toMatchObject({ sessionKey: "agent:ops:webchat:abc", source: "project-voice" });
    requestVoiceCall({ agentId: "main", source: "agent-wake" }, storage);
    expect(takeVoiceIntent(storage)).not.toHaveProperty("sessionKey");
  });
});

describe("the Voice page has no Robovoice", () => {
  it("no Robovoice sign-in, linking, credits or robovoice.* RPCs in the page", () => {
    for (const f of ["voice-console.ts", "call-store.ts", "session-view.ts", "console-state.ts", "local-call-session.ts"]) {
      const code = src(f);
      expect(code, f).not.toMatch(/robovoice\.[a-z]/i);
      expect(code, f).not.toMatch(/Connect Robovoice|device.code|credits?\b|top.up|wallet/i);
    }
    for (const f of ["call-session.ts", "console-actions.ts", "../robovoice/pipeline-editor.ts", "../../components/robovoice-link.ts"]) {
      expect(existsSync(join(here, f)), f).toBe(false);
    }
  });

  it("calls always run on the gateway's own voice (STT → voice turn → TTS)", () => {
    const store = src("call-store.ts");
    expect(store).toMatch(/new LocalVoiceCallSession\(browserLocalCallDeps\(emit\)\)/);
    const local = src("local-call-session.ts");
    expect(local).toMatch(/\/api\/voice\/stt/);
    expect(local).toMatch(/\/api\/voice\/turn/);
    expect(local).toMatch(/\/api\/voice\/tts/);
  });

  it("Settings points at Setup › Voice for local engines and provider keys", () => {
    const console_ = src("voice-console.ts");
    expect(console_).toMatch(/voice\.runtime\.status/);
    expect(console_).toMatch(/Open Setup › Voice/);
    expect(console_).toMatch(/OpenAI, Groq, Deepgram, ElevenLabs or Cartesia/);
  });
});
