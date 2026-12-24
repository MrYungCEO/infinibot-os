import { describe, expect, it } from "vitest";
import { formatSttLogLine } from "./server-voice-stt.js";
import { applyProxyFriendlyKeepAlive, GATEWAY_KEEP_ALIVE_MS } from "./server-http.js";

describe("STT request log line", () => {
  it("records size, route, model, status, time and transcript length", () => {
    expect(
      formatSttLogLine(200, 1210, {
        bytes: 224_044,
        route: "docker",
        model: "Systran/faster-whisper-medium",
        encoding: "wav",
        chars: 58,
      }),
    ).toBe(
      "POST /api/voice/stt 200 1210ms in=224044B enc=wav route=docker model=Systran/faster-whisper-medium text=58 chars",
    );
  });

  it("records the failure reason", () => {
    expect(
      formatSttLogLine(404, 30, {
        bytes: 10,
        route: "docker",
        model: "whisper-small",
        error: "Model 'whisper-small' is not installed locally",
      }),
    ).toContain("error=\"Model 'whisper-small' is not installed locally\"");
  });
});

describe("gateway keep-alive vs reverse proxies", () => {
  it("outlives tailscale serve's idle reuse so a proxied POST is never reset", () => {
    const server = { keepAliveTimeout: 5_000, headersTimeout: 60_000 };
    applyProxyFriendlyKeepAlive(server);
    expect(server.keepAliveTimeout).toBe(GATEWAY_KEEP_ALIVE_MS);
    expect(GATEWAY_KEEP_ALIVE_MS).toBeGreaterThan(90_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });
});
