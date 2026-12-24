import { describe, expect, it } from "vitest";
import { GaplessScheduler, parseWav, pauseAfter, trimSilence } from "./gapless-audio.js";

function wav16(samples: number[], rate = 24000, dataLen?: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, dataLen ?? samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.round(s * 32767), true));
  return buf;
}

describe("parseWav", () => {
  it("reads PCM16 mono", () => {
    const pcm = parseWav(wav16([0, 0.5, -0.5, 1]))!;
    expect(pcm.sampleRate).toBe(24000);
    expect([...pcm.samples].map((x) => Math.round(x * 100) / 100)).toEqual([0, 0.5, -0.5, 1]);
  });

  it("reads a streamed WAV whose header carries a bogus data length", () => {
    const pcm = parseWav(wav16([0.1, 0.2, 0.3], 24000, 0xffffffff - 36))!;
    expect(pcm.samples.length).toBe(3);
  });

  it("returns null for non-WAV (MP3) so the browser decoder is used", () => {
    expect(parseWav(new Uint8Array(100).fill(0xff).buffer)).toBeNull();
  });
});

describe("trimSilence", () => {
  it("drops leading/trailing silence but keeps a short pad", () => {
    const rate = 1000;
    const s = new Float32Array(1000);
    for (let i = 300; i < 700; i++) s[i] = 0.5;
    const [a, b] = trimSilence(s, rate, { padS: 0.02 });
    expect(a).toBeGreaterThanOrEqual(275);
    expect(a).toBeLessThanOrEqual(300);
    expect(b).toBeGreaterThanOrEqual(700);
    expect(b).toBeLessThanOrEqual(725);
  });

  it("leaves an all-quiet clip alone", () => {
    expect(trimSilence(new Float32Array(500), 1000)).toEqual([0, 500]);
  });
});

describe("GaplessScheduler", () => {
  it("places clips back to back with the requested pause (no underrun)", () => {
    const s = new GaplessScheduler({ leadS: 0.05 });
    const a = s.place(10, 2, { first: true });
    expect(a.startAt).toBeCloseTo(10.05);
    // Next clip is ready while the first plays.
    const b = s.place(11, 1.5, { pauseS: 0.09 });
    expect(b.startAt).toBeCloseTo(12.05 + 0.09);
    expect(b.underrun).toBe(false);
    expect(b.gapS).toBeCloseTo(0.09);
  });

  it("counts an underrun when the next clip arrives after the previous ended, and grows the lead", () => {
    const s = new GaplessScheduler({ leadS: 0.05 });
    s.place(0, 1, { first: true }); // ends at 1.05
    const late = s.place(1.5, 1, { pauseS: 0.09 });
    expect(late.underrun).toBe(true);
    expect(late.gapS).toBeCloseTo(0.5);
    expect(s.currentLeadS).toBeCloseTo(0.1);
  });

  it("a new turn's first clip waits for the previous turn to finish (no overlap)", () => {
    const s = new GaplessScheduler({ leadS: 0.05 });
    s.place(0, 3, { first: true });
    const next = s.place(1, 1, { first: true });
    expect(next.startAt).toBeCloseTo(3.05);
    expect(next.underrun).toBe(false);
  });

  it("busy() and reset()", () => {
    const s = new GaplessScheduler();
    s.place(0, 1, { first: true });
    expect(s.busy(0.5)).toBe(true);
    s.reset();
    expect(s.busy(0.5)).toBe(false);
  });
});

describe("pauseAfter", () => {
  it("sentence > clause > mid-sentence, always under 150 ms", () => {
    expect(pauseAfter(undefined)).toBe(0);
    expect(pauseAfter("Done.")).toBeCloseTo(0.08);
    expect(pauseAfter("So,")).toBeCloseTo(0.04);
    expect(pauseAfter("and then")).toBeCloseTo(0.01);
    for (const t of ["Hi!", "Why?", "Well…", 'He said "go."']) expect(pauseAfter(t)).toBeLessThan(0.15);
  });
});
