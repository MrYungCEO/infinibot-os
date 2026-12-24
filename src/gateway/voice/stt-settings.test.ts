import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import {
  loadSttSettings,
  normalizeSttSettings,
  saveSttSettings,
  sttStatusFromHealth,
} from "./stt-settings.js";

describe("stt settings", () => {
  it("defaults to English and dedupes/trims vocabulary", () => {
    expect(normalizeSttSettings(null)).toEqual({ language: "en", vocabulary: [] });
    expect(
      normalizeSttSettings({
        language: "auto",
        vocabulary: [" Spectre ", "spectre", "", 3, "Alpha"],
      }),
    ).toEqual({
      language: "auto",
      vocabulary: ["Spectre", "Alpha"],
    });
    expect(
      normalizeSttSettings({ language: "nonsense!", vocabulary: "Romeo, Sierra\nWhiskey" }),
    ).toEqual({
      language: "en",
      vocabulary: ["Romeo", "Sierra", "Whiskey"],
    });
  });

  it("round-trips through the file atomically", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stt-settings-"));
    const file = path.join(dir, "voice-stt.json");
    saveSttSettings({ language: "en", vocabulary: ["SIRATECH", "Clothing Brand AI OS"] }, file);
    expect(loadSttSettings(file)).toEqual({
      language: "en",
      vocabulary: ["SIRATECH", "Clothing Brand AI OS"],
    });
    expect(fs.readdirSync(dir)).toEqual(["voice-stt.json"]);
  });
});

describe("stt live status", () => {
  const turbo = "deepdml/faster-whisper-large-v3-turbo-ct2";
  it("reports the live model/device/latency with no warning when they match", () => {
    const s = sttStatusFromHealth(turbo, "http://127.0.0.1:8003", {
      model: turbo,
      device: "cuda",
      computeType: "float16",
      configuredDevice: "cuda",
      stats: {
        cpuFallbacks: 0,
        msPerAudioSecP50: 180,
        last: { latencyMs: 912, audioSec: 5.1, at: 1 },
      },
    });
    expect(s).toMatchObject({
      liveModel: turbo,
      device: "cuda",
      lastLatencyMs: 912,
      lastAudioSec: 5.1,
      warnings: [],
    });
  });

  it("warns when the running listener is not the configured model", () => {
    const s = sttStatusFromHealth(turbo, "http://127.0.0.1:8002", {
      model: "Systran/faster-whisper-medium",
      device: "cpu",
    });
    expect(s.warnings.join(" ")).toMatch(/running listener is Systran\/faster-whisper-medium/);
  });

  it("surfaces the CPU fallback and an unreachable server", () => {
    const fb = sttStatusFromHealth(turbo, "u", {
      model: turbo,
      device: "cpu",
      configuredDevice: "cuda",
      warning: "GPU speech-to-text could not start",
    });
    expect(fb.warnings).toEqual(["GPU speech-to-text could not start"]);
    const cpu = sttStatusFromHealth(turbo, "u", {
      model: turbo,
      device: "cpu",
      configuredDevice: "cuda",
    });
    expect(cpu.warnings[0]).toMatch(/CPU/);
    const down = sttStatusFromHealth(turbo, "u", null);
    expect(down.reachable).toBe(false);
    expect(down.warnings[0]).toMatch(/not answering/);
  });
});
