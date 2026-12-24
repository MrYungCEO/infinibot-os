import { describe, expect, it } from "vitest";

import { PartialTranscriber, type PartialTail } from "../../lib/stt/partial-transcriber.js";
import type { CallState } from "./console-state.js";
import { LocalVoiceCallSession, type LocalCallDeps, type LocalPartialBody, type LocalTurnBody, type LocalTurnEvent, type VoicePlayer } from "./local-call-session.js";
import { SILENT_LEVELS } from "./live-state.js";

const tick = () => new Promise((r) => setTimeout(r, 0));
const FRAME = 512; // 32 ms at 16 kHz

function frame(): Float32Array {
  return new Float32Array(FRAME);
}

describe("PartialTranscriber (streaming STT)", () => {
  it("re-transcribes the audio so far every interval and stabilizes the words", async () => {
    const hyps = ["can you", "can you check the", "can you check the board"];
    const seen: Array<{ stable: string; unstable: string; audioMs: number }> = [];
    const lengths: number[] = [];
    const tx = new PartialTranscriber({
      transcribe: async (wav) => {
        lengths.push(Number(await wav.text()));
        return hyps.shift() ?? "";
      },
      encodeWav: (pcm) => new Blob([String(pcm.length)]),
      onPartial: (u) => seen.push({ stable: u.stable, unstable: u.unstable, audioMs: u.audioMs }),
      intervalMs: 300,
      minAudioMs: 300,
      now: () => 0,
    });
    tx.start();
    for (let i = 0; i < 40; i++) {
      tx.push(frame(), 0.9);
      await tick();
    }
    expect(seen.map((s) => s.stable)).toEqual(["", "can you", "can you check the"]);
    expect(seen.at(-1)?.unstable).toBe("board");
    // Each pass gets MORE audio (the whole utterance so far), never overlapping passes.
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(new Set(lengths).size).toBe(lengths.length);
    const tail = tx.stop();
    expect(tail.text).toBe("can you check the board");
    expect(tail.passes).toBe(3);
  });

  it("stop(): complete only when the newest hypothesis heard every voiced frame", async () => {
    const mk = () =>
      new PartialTranscriber({
        transcribe: async () => "open the board",
        encodeWav: () => new Blob(["x"]),
        onPartial: () => undefined,
        intervalMs: 300,
        minAudioMs: 300,
        now: () => 0,
      });
    const a = mk();
    a.start();
    for (let i = 0; i < 12; i++) {
      a.push(frame(), 0.9);
      await tick();
    }
    // Trailing silence (VAD redemption): one more pass hears the last words.
    for (let i = 0; i < 12; i++) {
      a.push(frame(), 0.05);
      await tick();
    }
    expect(a.stop().complete).toBe(true);

    const b = mk();
    b.start();
    for (let i = 0; i < 12; i++) {
      b.push(frame(), 0.9);
      await tick();
    }
    // More speech after the last pass, then the utterance ended before another pass.
    for (let i = 0; i < 3; i++) b.push(frame(), 0.9);
    const tail = b.stop();
    expect(tail.complete).toBe(false);
    expect(tail.lastVoicedMs).toBeGreaterThan(tail.coveredMs);
  });

  it("whisper noise is never a partial; nothing runs after stop()", async () => {
    let calls = 0;
    const seen: string[] = [];
    const tx = new PartialTranscriber({
      transcribe: async () => (calls++, "Thank you."),
      encodeWav: () => new Blob(["x"]),
      onPartial: (u) => seen.push(u.text),
      isNoise: (t) => /^thank you\.?$/i.test(t),
      intervalMs: 300,
      minAudioMs: 300,
      now: () => 0,
    });
    tx.start();
    for (let i = 0; i < 12; i++) {
      tx.push(frame(), 0.9);
      await tick();
    }
    expect(seen).toEqual([]);
    tx.stop();
    const before = calls;
    for (let i = 0; i < 20; i++) tx.push(frame(), 0.9);
    await tick();
    expect(calls).toBe(before);
  });
});

// ── the call ────────────────────────────────────────────────────────────────

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function harness(
  script: (body: LocalTurnBody, on: (e: LocalTurnEvent) => void, signal: AbortSignal) => Promise<void> | void,
  extra: Partial<LocalCallDeps> = {},
) {
  const states: CallState[] = [];
  const turns: Array<LocalTurnBody & { aborted?: () => boolean }> = [];
  const partials: LocalPartialBody[] = [];
  const played: string[] = [];
  const finals: Array<Deferred<string>> = [];
  let playing = false;
  const player: VoicePlayer = {
    synth: async (text) => new Blob([text]),
    play: async (audio) => {
      playing = true;
      played.push(await audio.text());
      playing = false;
    },
    stop: () => undefined,
    level: () => 40,
    playing: () => playing,
    setOutput: async () => "applied",
    unlock: () => undefined,
  };
  const deps: LocalCallDeps = {
    onChange: (s) => states.push(s),
    openMic: async () => ({
      pause: () => undefined,
      resume: () => undefined,
      destroy: async () => undefined,
      levels: () => SILENT_LEVELS,
      speaking: () => false,
      encodeWav: () => new Blob(["pcm"]),
    }),
    // The FINAL transcript: resolved by the test (so speculation can run first).
    transcribe: (wav) => {
      const d = deferred<string>();
      finals.push(d);
      void wav;
      return d.promise;
    },
    turn: async (body, on, signal) => {
      turns.push({ ...body, aborted: () => signal.aborted });
      await script(body, on, signal);
    },
    partial: async (b) => {
      partials.push(b);
    },
    streaming: () => true,
    player,
    newCallKey: () => "local-test",
    setTimer: () => 0,
    clearTimer: () => undefined,
    ...extra,
  };
  const session = new LocalVoiceCallSession(deps);
  return { session, states, turns, partials, played, finals };
}

const tailOf = (text: string, complete = true): PartialTail => ({ text, stable: text, coveredMs: 1200, lastVoicedMs: complete ? 1100 : 1400, totalMs: 1800, complete, passes: 3 });

const replyWith = (text: string) => (body: LocalTurnBody, on: (e: LocalTurnEvent) => void) => {
  if (body.poll || body.ended) return;
  on({ delta: text });
  on({ done: true, text });
};

describe("LocalVoiceCallSession — streaming partials", () => {
  it("shows the words live (stable vs tentative) and sends each NEW stable prefix to the gateway", async () => {
    const h = harness(replyWith("Sure."));
    await h.session.begin("main");
    h.session.onSpeechStart();
    h.session.onPartial({ text: "can you", stable: "", unstable: "can you", grew: false, corrected: false });
    h.session.onPartial({ text: "can you check the", stable: "can you", unstable: "check the", grew: true, corrected: false });
    h.session.onPartial({ text: "can you check the board", stable: "can you check the", unstable: "board", grew: true, corrected: false });
    h.session.onPartial({ text: "can you check the board", stable: "can you check the", unstable: "board", grew: false, corrected: false });
    const live = h.session.state.transcript.at(-1)!;
    expect(live).toMatchObject({ who: "you", text: "can you check the board", stable: "can you check the", final: false });
    expect(h.partials.map((p) => [p.seq, p.stable])).toEqual([
      [1, "can you"],
      [2, "can you check the"],
    ]);
    expect(h.partials[0]).toMatchObject({ callKey: "local-test", agentId: "main" });
  });

  it("the final transcript replaces the live line (one line, no flicker)", async () => {
    const h = harness(replyWith("On it."));
    await h.session.begin("main");
    h.session.onSpeechStart();
    h.session.onPartial({ text: "open the", stable: "", unstable: "open the", grew: false, corrected: false });
    const p = h.session.onUtterance(new Blob(["x"]), tailOf("open the", false));
    h.finals[0].resolve("Open the board.");
    await p;
    const you = h.session.state.transcript.filter((l) => l.who === "you");
    expect(you).toHaveLength(1);
    expect(you[0]).toMatchObject({ text: "Open the board.", final: true });
  });

  it("a CLI-routed call never sends partials (the gateway would not use them)", async () => {
    const h = harness(replyWith("ok"));
    await h.session.begin("main", { useCliRoute: true });
    h.session.onSpeechStart();
    h.session.onPartial({ text: "run the tests", stable: "run the", unstable: "tests", grew: true, corrected: false });
    expect(h.partials).toEqual([]);
  });
});

describe("LocalVoiceCallSession — barge-in on partials", () => {
  it("barge-in on: the first real words stop the running turn at once and cancel the gateway's speculation", async () => {
    const started = deferred<void>();
    const h = harness(
      async (body, _on, signal) => {
        if (body.poll || body.ended) return;
        started.resolve();
        await new Promise<void>((r) => signal.addEventListener("abort", () => r()));
      },
      { bargeIn: () => true },
    );
    await h.session.begin("main");
    const p = h.session.onUtterance(new Blob(["x"]));
    h.finals[0].resolve("tell me a long story");
    await started.promise;
    expect(h.turns[0].aborted!()).toBe(false);
    h.session.onSpeechStart();
    h.session.onPartial({ text: "stop", stable: "", unstable: "stop", grew: false, corrected: false });
    expect(h.turns[0].aborted!()).toBe(true);
    expect(h.partials).toContainEqual(expect.objectContaining({ cancel: true }));
    expect(h.session.state.agentState).toBe("listening");
    await p;
  });

  it("barge-in off (default): partials never stop the turn", async () => {
    const release = deferred<void>();
    const h = harness(async (body, on) => {
      if (body.poll || body.ended) return;
      await release.promise;
      on({ done: true, text: "Done." });
    });
    await h.session.begin("main");
    const p = h.session.onUtterance(new Blob(["x"]));
    h.finals[0].resolve("do the thing");
    await tick();
    h.session.onSpeechStart();
    h.session.onPartial({ text: "and also", stable: "", unstable: "and also", grew: false, corrected: false });
    expect(h.turns[0].aborted!()).toBe(false);
    expect(h.partials.some((b) => b.cancel)).toBe(false);
    release.resolve();
    await p;
  });

  it("the agent's own voice in the mic is not a barge-in", async () => {
    const h = harness(replyWith("The build is green and the tests pass."), { bargeIn: () => true });
    await h.session.begin("main");
    const p = h.session.onUtterance(new Blob(["x"]));
    h.finals[0].resolve("how is the build");
    await p;
    h.session.onSpeechStart();
    h.session.onPartial({ text: "the build is green", stable: "the build", unstable: "is green", grew: true, corrected: false });
    expect(h.partials.some((b) => b.cancel)).toBe(false);
    expect(h.session.state.transcript.some((l) => l.id.startsWith("u-live"))).toBe(false);
  });
});

describe("LocalVoiceCallSession — speculative turn at end of speech", () => {
  it("starts the turn on the last partial before the final transcript; audio waits for the confirmation", async () => {
    const h = harness(replyWith("You have three tasks."));
    await h.session.begin("main");
    h.session.onSpeechStart();
    const p = h.session.onUtterance(new Blob(["x"]), tailOf("what is on my board"));
    await tick();
    // The turn is already running on the partial…
    expect(h.turns[0]).toMatchObject({ message: "what is on my board", speculative: true });
    expect(h.turns[0].turnId).toMatch(/^spec-/);
    // …but nothing was heard or shown yet.
    expect(h.played).toEqual([]);
    expect(h.session.state.transcript.some((l) => l.who === "agent")).toBe(false);
    h.finals[0].resolve("What is on my board?");
    await p;
    await h.session["speechChain"];
    expect(h.partials).toContainEqual(expect.objectContaining({ confirm: h.turns[0].turnId }));
    expect(h.played).toEqual(["You have three tasks."]);
    expect(h.turns.filter((t) => !t.poll && !t.ended)).toHaveLength(1);
    expect(h.session.state.transcript.map((l) => [l.who, l.text, l.final])).toEqual([
      ["you", "What is on my board?", true],
      ["agent", "You have three tasks.", true],
    ]);
  });

  it("a different final transcript drops the speculative turn (rejected, never heard) and answers the real words", async () => {
    const h = harness((body, on) => {
      if (body.poll || body.ended) return;
      const text = body.speculative ? "Sending the report to Mark." : "Sending the report to Mike.";
      on({ delta: text });
      on({ done: true, text });
    });
    await h.session.begin("main");
    h.session.onSpeechStart();
    const p = h.session.onUtterance(new Blob(["x"]), tailOf("send the report to mark"));
    await tick();
    expect(h.turns[0].speculative).toBe(true);
    h.finals[0].resolve("Send the report to Mike.");
    await p;
    await h.session["speechChain"];
    expect(h.partials).toContainEqual(expect.objectContaining({ reject: h.turns[0].turnId }));
    expect(h.turns[0].aborted!()).toBe(true);
    const real = h.turns.filter((t) => !t.poll && !t.ended);
    expect(real).toHaveLength(2);
    expect(real[1]).toMatchObject({ message: "Send the report to Mike." });
    expect(real[1].speculative).toBeUndefined();
    expect(h.played).toEqual(["Sending the report to Mike."]);
  });

  it("no speculation when the last partial missed voiced audio", async () => {
    const h = harness(replyWith("Okay."));
    await h.session.begin("main");
    h.session.onSpeechStart();
    const p = h.session.onUtterance(new Blob(["x"]), tailOf("open the", false));
    await tick();
    expect(h.turns).toHaveLength(0);
    h.finals[0].resolve("open the calendar");
    await p;
    expect(h.turns[0]).toMatchObject({ message: "open the calendar" });
    expect(h.turns[0].speculative).toBeUndefined();
  });
});
