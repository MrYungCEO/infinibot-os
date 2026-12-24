import { describe, expect, it } from "vitest";

import { planChunks, trimSilence } from "./silence-trim.js";

const RATE = 16000;
let seed = 1;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647 - 0.5;
};
/** Speech-like burst: a few harmonics with a syllable envelope. */
const speech = (sec: number, amp = 0.3) =>
  Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => {
    const t = i / RATE;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
    return (
      amp *
      env *
      (Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 360 * t) + 0.2 * rnd())
    );
  });
const noise = (sec: number, amp = 0.004) =>
  Float32Array.from({ length: Math.round(sec * RATE) }, () => amp * rnd());
const cat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

describe("trimSilence", () => {
  it("cuts long trailing room noise after speech", () => {
    const r = trimSilence(cat(noise(1), speech(2.4), noise(40)), RATE);
    expect(r.changed).toBe(true);
    expect(r.samples.length / RATE).toBeLessThan(4);
    expect(r.samples.length / RATE).toBeGreaterThan(2.4);
    expect(r.stats.cutTailSec).toBeGreaterThan(38);
    expect(r.nearSilent).toBe(false);
  });

  it("finds a short phrase in a long noisy recording (speech = 3% of the clip)", () => {
    const r = trimSilence(cat(speech(2.4), noise(75, 0.02)), RATE);
    expect(r.changed).toBe(true);
    expect(r.samples.length / RATE).toBeLessThan(4);
  });

  it("shortens long internal pauses but keeps every speech part", () => {
    const r = trimSilence(cat(speech(3), noise(10), speech(3), noise(12), speech(3)), RATE);
    expect(r.stats.collapsedGaps).toBe(2);
    expect(r.samples.length / RATE).toBeGreaterThan(9);
    expect(r.samples.length / RATE).toBeLessThan(13);
  });

  it("never empties pure silence — returns the original, flagged near-silent", () => {
    const sil = new Float32Array(RATE * 10);
    const r = trimSilence(sil, RATE);
    expect(r.samples).toBe(sil);
    expect(r.changed).toBe(false);
    expect(r.nearSilent).toBe(true);
  });

  it("never empties pure noise", () => {
    const n = noise(10);
    const r = trimSilence(n, RATE);
    expect(r.samples.length).toBe(n.length);
  });

  it("keeps quiet speech that a strict VAD would strip (the old 'kept: <none>' case)", () => {
    const quiet = cat(noise(0.5, 0.0005), speech(2, 0.01), noise(0.5, 0.0005));
    const r = trimSilence(quiet, RATE);
    expect(r.samples.length / RATE).toBeGreaterThan(2);
  });

  it("leaves continuous speech alone", () => {
    const s = speech(8);
    const r = trimSilence(s, RATE);
    expect(r.samples.length).toBeGreaterThanOrEqual(s.length - RATE * 0.5);
  });

  it("leaves short clips alone", () => {
    const s = cat(noise(0.3), speech(0.6));
    expect(trimSilence(s, RATE).samples).toBe(s);
  });

  it("ignores a single click in silence", () => {
    const sil = new Float32Array(RATE * 5);
    sil[RATE * 2] = 0.9;
    const r = trimSilence(sil, RATE);
    expect(r.samples).toBe(sil);
    expect(r.nearSilent).toBe(true);
  });
});

describe("planChunks", () => {
  it("one chunk for short audio", () => {
    expect(planChunks(speech(20), RATE)).toEqual([[0, 20 * RATE]]);
  });

  it("splits long audio at the pauses, every window ≤ 28 s, nothing lost", () => {
    const a = cat(
      speech(12),
      noise(1),
      speech(12),
      noise(1),
      speech(12),
      noise(1),
      speech(12),
      noise(1),
      speech(10),
    );
    const chunks = planChunks(a, RATE);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0]![0]).toBe(0);
    expect(chunks[chunks.length - 1]![1]).toBe(a.length);
    for (let i = 0; i < chunks.length; i++) {
      const [s, e] = chunks[i]!;
      expect((e - s) / RATE).toBeLessThanOrEqual(28);
      if (i > 0) expect(s).toBe(chunks[i - 1]![1]);
    }
    // Cuts land in the pauses (speech is 12 s, pauses 1 s): 12–13 s, 25–26 s, …
    const cut = chunks[0]![1] / RATE;
    expect(cut > 25 && cut < 26).toBe(true);
  });
});
