import { describe, expect, it } from "vitest";
import {
  formatClock,
  formatTimestamp,
  segmentsFromVerbose,
  toMarkdownDoc,
  toPlainText,
  toSrt,
  toTimestampedTxt,
  splitLongSegment,
  transcribeFileBytes,
} from "./file-transcribe.js";
import { encodeWav } from "./stt-guard.js";

describe("file-transcribe formatting", () => {
  it("formats timestamps", () => {
    expect(formatTimestamp(3725.5)).toBe("01:02:05,500");
    expect(formatTimestamp(1.2, ".")).toBe("00:00:01.200");
    expect(formatClock(62.3)).toBe("01:02");
    expect(formatClock(3725)).toBe("1:02:05");
  });
  const segs = [
    { start: 0.5, end: 2, text: "Hello world." },
    { start: 62, end: 64.25, text: "Second line." },
  ];
  it("writes SRT / txt / plain / markdown", () => {
    expect(toSrt(segs)).toBe(
      "1\n00:00:00,500 --> 00:00:02,000\nHello world.\n\n2\n00:01:02,000 --> 00:01:04,250\nSecond line.\n",
    );
    expect(toTimestampedTxt(segs)).toBe("[00:00] Hello world.\n[01:02] Second line.\n");
    expect(toPlainText(segs)).toBe("Hello world. Second line.");
    const md = toMarkdownDoc("clip.wav", segs, { source: "clip.wav", durationSec: 64 });
    expect(md).toContain("# Transcript: clip.wav");
    expect(md).toContain("**[00:00]** Hello world.");
    expect(md).toContain("**[01:02]** Second line.");
  });
  it("offsets segments and drops hallucinated noise", () => {
    const out = segmentsFromVerbose(
      {
        segments: [
          { start: 1, end: 2, text: " Hi there " },
          { start: 3, end: 4, text: "Thank you." },
          { start: 5, end: 6, text: "x", no_speech_prob: 0.95, avg_logprob: -2 },
        ],
      },
      28,
    );
    expect(out).toEqual([{ start: 29, end: 30, text: "Hi there" }]);
  });
});

describe("splitLongSegment", () => {
  it("keeps short segments and splits long ones at sentence ends", () => {
    expect(splitLongSegment({ start: 0, end: 5, text: "Short one." })).toEqual([
      { start: 0, end: 5, text: "Short one." },
    ]);
    const out = splitLongSegment({
      start: 10,
      end: 30,
      text: "First sentence here. Second one. Third.",
    });
    expect(out.map((o) => o.text)).toEqual(["First sentence here.", "Second one.", "Third."]);
    expect(out[0].start).toBe(10);
    expect(out.at(-1)!.end).toBeCloseTo(30, 5);
    expect(out[1].start).toBeCloseTo(out[0].end, 5);
  });
});

describe("transcribeFileBytes", () => {
  it("chunks a wav and merges absolute-time segments", async () => {
    const tone = new Float32Array(16_000 * 3).fill(0.2);
    const wav = encodeWav(tone);
    let calls = 0;
    const r = await transcribeFileBytes(wav, {
      model: "m",
      call: async () => {
        calls++;
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ segments: [{ start: 0, end: 1, text: "ok" }] }),
        };
      },
    });
    expect(calls).toBeGreaterThan(0);
    expect(r.segments[0]).toEqual({ start: 0, end: 1, text: "ok" });
    expect(r.durationSec).toBeCloseTo(3, 1);
  });
  it("surfaces STT failure", async () => {
    const wav = encodeWav(new Float32Array(16_000).fill(0.2));
    await expect(
      transcribeFileBytes(wav, {
        model: "m",
        call: async () => ({ ok: false, status: 503, body: "busy" }),
      }),
    ).rejects.toThrow(/503/);
  });
});
