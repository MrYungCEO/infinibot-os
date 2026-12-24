import { describe, expect, it } from "vitest";
import { StreamingDictation, joinDraft, type DictationDeps } from "./streaming-dictation.js";
import type { Capture } from "./audio-capture.js";

function harness(opts: { finalText?: string; partialText?: string; seconds?: number; fail?: boolean } = {}) {
  const texts: Array<[string, boolean]> = [];
  const phases: string[] = [];
  let tickFn: (() => void) | null = null;
  const cap: Capture = {
    level: 0.4,
    seconds: opts.seconds ?? 2,
    snapshot: () => new Float32Array(10),
    stop: () => new Float32Array(10),
    cancel: () => undefined,
  };
  const deps: DictationDeps = {
    openCapture: async () => cap,
    transcribePartial: async () => opts.partialText ?? "hello wor",
    transcribeFinal: async () => {
      if (opts.fail) throw new Error("engine down");
      return opts.finalText ?? "hello world";
    },
    setInterval: (fn) => ((tickFn = fn), 1),
    clearInterval: () => (tickFn = null),
  };
  const d = new StreamingDictation(deps, { onPhase: (p) => phases.push(p), onText: (t, f) => texts.push([t, f]) });
  return { d, texts, phases, tick: () => tickFn?.() };
}

describe("joinDraft", () => {
  it("joins with one space", () => {
    expect(joinDraft("", "hi")).toBe("hi");
    expect(joinDraft("fix", "the hero")).toBe("fix the hero");
    expect(joinDraft("fix ", "x")).toBe("fix x");
    expect(joinDraft("keep", "  ")).toBe("keep");
  });
});

describe("StreamingDictation", () => {
  it("streams partials then replaces them with the final transcript", async () => {
    const h = harness();
    await h.d.start("Add");
    expect(h.phases).toEqual(["starting", "listening"]);
    h.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.texts.at(-1)).toEqual(["Add hello wor", false]);
    const out = await h.d.stop();
    expect(out).toBe("Add hello world");
    expect(h.texts.at(-1)).toEqual(["Add hello world", true]);
    expect(h.phases.at(-1)).toBe("idle");
  });
  it("keeps the draft when the clip is too short", async () => {
    const h = harness({ seconds: 0.1 });
    await h.d.start("keep");
    expect(await h.d.stop()).toBe("keep");
  });
  it("reports engine errors and leaves the draft", async () => {
    const h = harness({ fail: true });
    await h.d.start("x");
    expect(await h.d.stop()).toBe("x");
    expect(h.phases.at(-1)).toBe("error");
  });
  it("cancel releases the mic", async () => {
    const h = harness();
    await h.d.start("");
    h.d.cancel();
    expect(h.phases.at(-1)).toBe("idle");
  });
});
