import { describe, expect, it } from "vitest";
// The mobile Infini voice page's face geometry — the web face must stay identical.
// @ts-expect-error plain JS module from the Expo app
import * as mobile from "../../../../mobile/src/infini/face-math.js";
import * as web from "./infini-face-math";

const WEIGHTS = {
  idle: { idle: 1, listen: 0, think: 0, speak: 0, error: 0, connect: 0 },
  listening: { idle: 0, listen: 1, think: 0, speak: 0, error: 0, connect: 0 },
  thinking: { idle: 0, listen: 0, think: 1, speak: 0, error: 0, connect: 0 },
  speaking: { idle: 0, listen: 0, think: 0, speak: 1, error: 0, connect: 0 },
  error: { idle: 0, listen: 0, think: 0, speak: 0, error: 1, connect: 0 },
  blend: { idle: 0.4, listen: 0, think: 0.6, speak: 0, error: 0, connect: 0 },
};
const TIMES = [0, 0.13, 1.3, 2.7, 4.21, 9.99, 37.5];

describe("infini-face-math parity with mobile face-math.js", () => {
  it("faceFrame matches for every state, time, level and motion setting", () => {
    for (const w of Object.values(WEIGHTS))
      for (const t of TIMES)
        for (const env of [0, 0.35, 1])
          for (const motion of [0, 1]) expect(web.faceFrame(w, t, env, motion, 0, 0)).toEqual(mobile.faceFrame(w, t, env, motion, 0, 0));
  });

  it("body, eyes and mouth paths are identical", () => {
    for (const t of TIMES) {
      expect(web.blobPath(t, { wobble: 0.6, energy: 0.3 })).toBe(mobile.blobPath(t, { wobble: 0.6, energy: 0.3 }));
      for (const squash of [0, 0.5, 1]) expect(web.infinityEyes({ a: 44, height: 1.35, squash, steps: 40 })).toEqual(mobile.infinityEyes({ a: 44, height: 1.35, squash, steps: 40 }));
      const m = { width: 30, curve: 7, open: t % 12 };
      expect(web.mouthShape(m)).toBe(mobile.mouthShape(m));
      expect(web.blinkAmount(t)).toBe(mobile.blinkAmount(t));
      expect(web.lookAround(t)).toEqual(mobile.lookAround(t));
      expect(web.syntheticSpeechLevel(t)).toBe(mobile.syntheticSpeechLevel(t));
      expect(web.envelopeStep(0.2, 0.8, 16)).toBe(mobile.envelopeStep(0.2, 0.8, 16));
    }
  });

  it("shares the palette", () => {
    for (const [k, v] of Object.entries(web.FACE_COLORS)) expect(mobile.FACE_COLORS[k]).toBe(v);
  });
});

describe("infini-face element helpers", () => {
  it("normalises states (unknown → idle)", () => {
    expect(web.normalizeFaceState("THINKING")).toBe("thinking");
    expect(web.normalizeFaceState("speaking")).toBe("speaking");
    expect(web.normalizeFaceState("bogus")).toBe("idle");
    expect(web.normalizeFaceState(undefined)).toBe("idle");
  });

  it("small faces redraw less often", () => {
    expect(web.faceFrameInterval(24)).toBe(50);
    expect(web.faceFrameInterval(64)).toBe(33);
    expect(web.faceFrameInterval(160)).toBe(0);
  });

  it("reduced motion freezes the idle face (no blink, no float, no wobble)", () => {
    const f = web.faceFrame(WEIGHTS.idle, 4.25, 0, 0);
    expect(Math.abs(f.blink)).toBe(0);
    expect(Math.abs(f.floatY)).toBe(0);
    expect(Math.abs(f.wobble)).toBe(0);
    expect(Math.abs(f.pupil.dx)).toBe(0);
  });
});
