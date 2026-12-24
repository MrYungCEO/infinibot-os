import { describe, expect, it } from "vitest";
import { voiceErrorText, voiceFetch, voiceNetworkText } from "./voice-http.js";

const noSleep = async () => undefined;

describe("voiceFetch", () => {
  it("resends once when the browser drops the request (ERR_NETWORK_CHANGED → TypeError)", async () => {
    let calls = 0;
    const reasons: string[] = [];
    const fetchImpl = (async () => {
      calls++;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
    }) as typeof fetch;
    const res = await voiceFetch("/api/voice/stt", () => ({ method: "POST" }), { fetchImpl, sleep: noSleep, onRetry: (r) => reasons.push(r) });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(reasons).toEqual(["network"]);
  });

  it("resends an empty-body proxy 502 (tailscale serve keep-alive reset)", async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? new Response("", { status: 502 }) : new Response('{"text":"ok"}', { status: 200 }))) as typeof fetch;
    const res = await voiceFetch("/x", () => ({}), { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("does not resend a real gateway error (JSON body)", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('{"error":"model not installed"}', { status: 502 });
    }) as typeof fetch;
    const res = await voiceFetch("/x", () => ({}), { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(502);
    expect(calls).toBe(1);
  });

  it("gives up after one resend and never retries an abort", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await expect(voiceFetch("/x", () => ({}), { fetchImpl, sleep: noSleep })).rejects.toThrow(/Failed to fetch/);
    expect(calls).toBe(2);
    calls = 0;
    const ctl = new AbortController();
    ctl.abort();
    await expect(voiceFetch("/x", () => ({}), { fetchImpl, sleep: noSleep, signal: ctl.signal })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("builds a fresh request init for every try", async () => {
    const inits: number[] = [];
    let n = 0;
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? new Response("", { status: 504 }) : new Response("{}", { status: 200 }))) as typeof fetch;
    await voiceFetch("/x", () => (inits.push(++n), {}), { fetchImpl, sleep: noSleep });
    expect(inits).toEqual([1, 2]);
  });
});

describe("voiceErrorText", () => {
  it("reads every error shape the voice routes return", () => {
    expect(voiceErrorText({ error: "Speaches down" }, "x")).toBe("Speaches down");
    expect(voiceErrorText({ detail: "Model not installed" }, "x")).toBe("Model not installed");
    expect(voiceErrorText({ error: { message: "Unauthorized", type: "unauthorized", reason: "password_missing" } }, "x")).toBe(
      "not signed in to the gateway (401: password_missing)",
    );
    expect(voiceErrorText(null, "speech-to-text HTTP 500")).toBe("speech-to-text HTTP 500");
  });

  it("never renders [object Object]", () => {
    expect(voiceErrorText({ error: { code: 7 } }, "fallback")).toBe("fallback");
  });
});

describe("voiceNetworkText", () => {
  it("explains a dropped request", () => {
    expect(voiceNetworkText(new TypeError("Failed to fetch"))).toMatch(/dropped/);
    expect(voiceNetworkText(new Error("boom"))).toBe("boom");
  });
});
