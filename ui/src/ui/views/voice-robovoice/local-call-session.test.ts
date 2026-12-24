import { describe, expect, it, vi } from "vitest";
import type { CallState } from "./console-state.js";
import { LocalVoiceCallSession, isLikelyEcho, type LocalCallDeps, type LocalTurnBody, type LocalTurnEvent, type MicHandlers, type VoicePlayer } from "./local-call-session.js";
import { SILENT_LEVELS } from "./live-state.js";

function harness(
  script: (body: LocalTurnBody, on: (e: LocalTurnEvent) => void, signal: AbortSignal) => Promise<void> | void,
  extra: Partial<LocalCallDeps> = {},
) {
  const states: CallState[] = [];
  const turns: LocalTurnBody[] = [];
  const played: string[] = [];
  let mic: MicHandlers | null = null;
  let playing = false;
  const player: VoicePlayer = {
    synth: async (text) => new Blob([text], { type: "audio/mpeg" }),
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
  const timers: Array<() => void> = [];
  const deps: LocalCallDeps = {
    onChange: (s) => states.push(s),
    openMic: async (_id, h) => {
      mic = h;
      return { pause: () => undefined, resume: () => undefined, destroy: async () => undefined, levels: () => SILENT_LEVELS, speaking: () => false };
    },
    transcribe: async (wav) => wav.text(),
    turn: async (body, on, signal) => {
      turns.push(body);
      await script(body, on, signal);
    },
    player,
    newCallKey: () => "local-test",
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => undefined,
    ...extra,
  };
  const session = new LocalVoiceCallSession(deps);
  return { session, states, turns, played, timers, say: (t: string) => mic!.onSpeechEnd(new Blob([t])) };
}

describe("LocalVoiceCallSession", () => {
  it("opens the mic and goes live listening, with no account step", async () => {
    const h = harness(() => undefined);
    await h.session.begin("main");
    const s = h.session.state;
    expect(s.phase).toBe("active");
    expect(s.mode).toBe("device");
    expect(s.media).toBe("connected");
    expect(s.agentState).toBe("listening");
    expect(s.room).toBe("local-test");
  });

  it("a turn: your words → the reply streams into the transcript and is spoken as it arrives", async () => {
    const h = harness((body, on) => {
      if (body.poll || body.ended) return;
      on({ delta: "Seventeen times three " });
      on({ delta: "is fifty-one." });
      on({ done: true, text: "Seventeen times three is fifty-one." });
    });
    await h.session.begin("main", { sessionKey: "agent:main:webchat:abc" });
    await h.session.onUtterance(new Blob(["what is seventeen times three"]));
    const s = h.session.state;
    expect(s.transcript.map((l) => [l.who, l.text, l.final])).toEqual([
      ["you", "what is seventeen times three", true],
      ["agent", "Seventeen times three is fifty-one.", true],
    ]);
    // Only the reply is spoken: no relay narration in front of it, and as one
    // natural piece — never word-by-word fragments.
    expect(h.played).toEqual(["Seventeen times three is fifty-one."]);
    expect(h.turns[0]).toMatchObject({ message: "what is seventeen times three", agentId: "main", callKey: "local-test", sessionKey: "agent:main:webchat:abc" });
    expect(s.latency).toHaveLength(1);
    expect(s.agentState).toBe("listening");
  });

  it("only the explicit CLI-session pick asks for the CLI route; an agent call never does", async () => {
    const h = harness((body, on) => {
      if (!body.poll && !body.ended) on({ done: true, text: "ok" });
    });
    await h.session.begin("kv-manager");
    await h.session.onUtterance(new Blob(["status"]));
    expect(h.turns[0]).toMatchObject({ agentId: "kv-manager" });
    expect(h.turns[0].useCliRoute).toBeUndefined();
    await h.session.end();
    const c = harness((body, on) => {
      if (!body.poll && !body.ended) on({ done: true, text: "ok" });
    });
    await c.session.begin("main", { useCliRoute: true });
    await c.session.onUtterance(new Blob(["status"]));
    expect(c.turns[0]).toMatchObject({ agentId: "main", useCliRoute: true });
    // A chat-bound call never asks for it, even if the flag is passed.
    const b = harness((body, on) => {
      if (!body.poll && !body.ended) on({ done: true, text: "ok" });
    });
    await b.session.begin("main", { sessionKey: "agent:main:webchat:x", useCliRoute: true });
    await b.session.onUtterance(new Blob(["status"]));
    expect(b.turns[0].useCliRoute).toBeUndefined();
  });

  it("speaks results of spawned work when the line is quiet (poll)", async () => {
    const h = harness((body, on) => {
      if (body.poll) on({ done: true, text: "", updates: ["The coder finished: tests pass."], running: 0 });
    });
    await h.session.begin("main");
    await h.session.poll();
    expect(h.turns.at(-1)).toMatchObject({ poll: true, callKey: "local-test" });
    expect(h.played).toEqual(["The coder finished: tests pass."]);
    expect(h.session.state.transcript.at(-1)?.text).toBe("The coder finished: tests pass.");
  });

  it("drops Whisper noise and the agent's own echo", async () => {
    const h = harness((body, on) => {
      if (!body.poll && !body.ended) on({ done: true, text: "Sure thing, the build is green now." });
    });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["you"]));
    expect(h.turns).toHaveLength(0);
    await h.session.onUtterance(new Blob(["is the build green"]));
    await h.session.onUtterance(new Blob(["the build is green now"]));
    expect(h.turns.filter((t) => !t.poll)).toHaveLength(1);
  });

  it("end closes the call on the gateway (background results go to chat only)", async () => {
    const h = harness(() => undefined);
    await h.session.begin("main");
    await h.session.end();
    expect(h.session.state.phase).toBe("ended");
    expect(h.turns.at(-1)).toMatchObject({ ended: true, callKey: "local-test" });
  });

  it("a failed turn is said and shown, and the call keeps listening", async () => {
    const h = harness((body, on) => {
      if (!body.poll && !body.ended) on({ error: "model offline" });
    });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["hello there"]));
    expect(h.session.state.transcript.at(-1)?.text).toMatch(/model offline/);
    expect(h.session.state.agentState).toBe("listening");
  });
});

describe("LocalVoiceCallSession — STT is never silent (2026-11-04 regression)", () => {
  it("an utterance with no words is reported in the call state instead of vanishing", async () => {
    const h = harness(() => undefined);
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["   "]));
    expect(h.session.state.sttNotes).toBe(1);
    expect(h.session.state.sttNote).toMatchObject({ kind: "empty" });
    expect(h.session.state.sttNote?.text).toMatch(/no words/);
  });

  it("noise and echo drops say what was ignored", async () => {
    const h = harness((body, on) => {
      if (!body.poll && !body.ended) on({ done: true, text: "Sure thing, the build is green now." });
    });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["you"]));
    expect(h.session.state.sttNote).toMatchObject({ kind: "noise" });
    expect(h.session.state.sttNote?.text).toMatch(/"you"/);
    await h.session.onUtterance(new Blob(["is the build green"]));
    await h.session.onUtterance(new Blob(["the build is green now"]));
    expect(h.session.state.sttNote?.text).toMatch(/agent's own voice/);
    expect(h.session.state.sttNotes).toBe(2);
  });

  it("a dropped request is resent and the transcript still lands", async () => {
    const h = harness(() => undefined);
    let tries = 0;
    // Swap in a transcriber that drops the first try like ERR_NETWORK_CHANGED.
    (h.session as unknown as { deps: LocalCallDeps }).deps.transcribe = async (wav, _signal, onRetry) => {
      tries++;
      onRetry?.("network");
      return wav.text();
    };
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["what is the weather in paris"]));
    expect(tries).toBe(1);
    expect(h.session.state.sttNote).toMatchObject({ kind: "retry" });
    expect(h.session.state.transcript.find((l) => l.who === "you")?.text).toBe("what is the weather in paris");
  });

  it("a network failure shows a readable reason in the transcript", async () => {
    const h = harness(() => undefined);
    (h.session as unknown as { deps: LocalCallDeps }).deps.transcribe = async () => {
      throw new TypeError("Failed to fetch");
    };
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["hello"]));
    expect(h.session.state.transcript.at(-1)?.text).toMatch(/couldn't hear that: speech-to-text failed \(the request to the gateway was dropped/);
  });
});

describe("isLikelyEcho", () => {
  it("speech during a turn queues (no barge-in by default): the turn finishes, then the next runs", async () => {
    let release!: () => void;
    const aborted: string[] = [];
    const h = harness(async (body, on, signal) => {
      if (body.poll || body.ended) return;
      signal.addEventListener("abort", () => aborted.push(body.message ?? ""));
      if (body.message === "write the long report") {
        await new Promise<void>((r) => (release = r));
        on({ done: true, text: "Report done." });
        return;
      }
      on({ done: true, text: `Answer to ${body.message}.` });
    });
    await h.session.begin("main");
    const first = h.session.onUtterance(new Blob(["write the long report"]));
    await new Promise((r) => setTimeout(r, 0));
    await h.session.onUtterance(new Blob(["also check the email"]));
    await h.session.onUtterance(new Blob(["and the calendar"]));
    expect(h.session.queuedUtterances()).toEqual(["also check the email", "and the calendar"]);
    expect(aborted).toEqual([]); // the running turn was not killed
    release();
    await first;
    expect(h.turns.filter((t) => !t.poll && !t.ended).map((t) => t.message)).toEqual([
      "write the long report",
      "also check the email",
      "and the calendar",
    ]);
    expect(h.session.state.transcript.filter((l) => l.who === "agent").map((l) => l.text)).toEqual([
      "Report done.",
      "Answer to also check the email.",
      "Answer to and the calendar.",
    ]);
    expect(aborted).toEqual([]);
  });

  it("barge-in only when explicitly on: the new utterance cancels the running turn", async () => {
    const aborted: string[] = [];
    const h = harness(
      async (body, on, signal) => {
        if (body.poll || body.ended) return;
        signal.addEventListener("abort", () => aborted.push(body.message ?? ""));
        if (body.message === "slow one") {
          await new Promise<void>((r) => signal.addEventListener("abort", () => r()));
          return;
        }
        on({ done: true, text: "Fast." });
      },
      { bargeIn: () => true },
    );
    await h.session.begin("main");
    const first = h.session.onUtterance(new Blob(["slow one"]));
    await new Promise((r) => setTimeout(r, 0));
    await h.session.onUtterance(new Blob(["never mind, quick one"]));
    await first;
    expect(aborted).toEqual(["slow one"]);
    expect(h.session.queuedUtterances()).toEqual([]);
  });

  it("matches recent agent speech only", () => {
    const spoken = [{ text: "The build is green now.", at: 1000 }];
    expect(isLikelyEcho("the build is green", spoken, 2000)).toBe(true);
    expect(isLikelyEcho("the build is green", spoken, 60_000)).toBe(false);
    expect(isLikelyEcho("deploy it", spoken, 2000)).toBe(false);
  });
});

describe("LocalVoiceCallSession — smooth voice", () => {
  function streamingHarness(opts: { engines?: string[]; synthDelay?: (seq: number) => number } = {}) {
    const states: CallState[] = [];
    const synthCalls: Array<{ text: string; first?: boolean; engine?: string; seq?: number }> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let mic: MicHandlers | null = null;
    const player: VoicePlayer = {
      synth: async (text, _signal, o) => {
        synthCalls.push({ text, first: o?.first, engine: o?.engine, seq: o?.seq });
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, opts.synthDelay?.(o?.seq ?? 0) ?? 1));
        inFlight--;
        const clip = new Blob([text]) as Blob & { ttsEngine?: string };
        clip.ttsEngine = opts.engines?.[o?.seq ?? 0] ?? "chatterbox";
        return clip;
      },
      play: async (_a, _s, po) => ({ startAt: 0, gapS: po?.first ? 0 : (po?.pauseS ?? 0), underrun: false, durationS: 1, startInMs: 20 }),
      drain: async () => undefined,
      stop: () => undefined,
      level: () => 0,
      playing: () => false,
      setOutput: async () => "applied",
      unlock: () => undefined,
    };
    const reply = "Sure, I can help with that. Your calendar is clear this afternoon, so I booked the dentist for three. I also sent the confirmation to your email.";
    const session = new LocalVoiceCallSession({
      onChange: (s) => states.push(s),
      openMic: async (_id, h) => {
        mic = h;
        return { pause: () => undefined, resume: () => undefined, destroy: async () => undefined, levels: () => SILENT_LEVELS, speaking: () => false };
      },
      transcribe: async (wav) => wav.text(),
      turn: async (body, on) => {
        if (body.poll || body.ended) return;
        for (const w of reply.split(/(?<= )/)) on({ delta: w });
        on({ done: true, text: reply });
      },
      player,
      newCallKey: () => "local-test",
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    return { session, states, synthCalls, maxInFlight: () => maxInFlight, mic: () => mic };
  }

  it("synthesizes a word-streamed reply as a few sentence pieces, first one flagged", async () => {
    const h = streamingHarness();
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["book the dentist"]));
    expect(h.synthCalls.map((c) => c.text)).toEqual([
      "Sure, I can help with that.",
      // second piece is mid-sized (synthesized while the short first one plays)
      "Your calendar is clear this afternoon,",
      "so I booked the dentist for three. I also sent the confirmation to your email.",
    ]);
    expect(h.synthCalls.map((c) => c.first ?? false)).toEqual([true, false, false]);
    expect(h.synthCalls.map((c) => c.seq)).toEqual([0, 1, 2]);
  });

  it("keeps at most 2 syntheses in flight (bounded prefetch)", async () => {
    const h = streamingHarness({ synthDelay: () => 15 });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["book the dentist"]));
    expect(h.synthCalls).toHaveLength(3);
    expect(h.maxInFlight()).toBe(2);
  });

  it("after a Kokoro fallback the rest of the reply stays on Kokoro (no voice switch mid-reply)", async () => {
    // Piece 0 fell back; piece 1 was already in flight; piece 2 starts after piece 0 returned.
    const h = streamingHarness({ engines: ["kokoro-fallback", "chatterbox", "kokoro"], synthDelay: (seq) => (seq === 0 ? 1 : 10) });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["book the dentist"]));
    expect(h.synthCalls[0].engine).toBeUndefined();
    expect(h.synthCalls[2].engine).toBe("kokoro");
    const health = h.session.state.voiceHealth!;
    expect(health.fallbacks).toBe(1);
    expect(health.engine).toContain("kokoro-fallback");
  });

  it("speaks the first sentence before the rest of the reply has streamed", async () => {
    // The LLM streams one word every 5 ms (~1 s for this reply); synthesis takes 10 ms.
    const events: string[] = [];
    let mic: MicHandlers | null = null;
    const reply = "Sure, I can help with that. Your calendar is clear this afternoon, so I booked the dentist for three. I also sent the confirmation to your email.";
    const words = reply.split(/(?<= )/);
    const player: VoicePlayer = {
      synth: async (text, _s, o) => {
        events.push(`synth:${o?.seq}`);
        await new Promise((r) => setTimeout(r, 10));
        const clip = new Blob([text]) as Blob & { ttsEngine?: string };
        clip.ttsEngine = "chatterbox";
        return clip;
      },
      play: async (_a, _s, po) => {
        events.push(po?.first ? "play:first" : "play");
        return { startAt: 0, gapS: 0, underrun: false, durationS: 1, startInMs: 0 };
      },
      drain: async () => undefined,
      stop: () => undefined,
      level: () => 0,
      playing: () => false,
      setOutput: async () => "applied",
      unlock: () => undefined,
    };
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const session = new LocalVoiceCallSession({
      onChange: () => undefined,
      openMic: async (_id, h) => {
        mic = h;
        return { pause: () => undefined, resume: () => undefined, destroy: async () => undefined, levels: () => SILENT_LEVELS, speaking: () => false };
      },
      transcribe: async (wav) => wav.text(),
      turn: async (body, on) => {
        if (body.poll || body.ended) return;
        for (const [i, w] of words.entries()) {
          await new Promise((r) => setTimeout(r, 5));
          events.push(`delta:${i}`);
          on({ delta: w });
        }
        events.push("reply-done");
        on({ done: true, text: reply });
      },
      player,
      newCallKey: () => "local-test",
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    void mic;
    await session.begin("main");
    await session.onUtterance(new Blob(["book the dentist"]));
    const firstPlay = events.indexOf("play:first");
    const replyDone = events.indexOf("reply-done");
    expect(firstPlay).toBeGreaterThan(-1);
    expect(firstPlay).toBeLessThan(replyDone);
    // Played while most of the reply's words had not even arrived yet.
    const deltasBefore = events.slice(0, firstPlay).filter((e) => e.startsWith("delta:")).length;
    expect(deltasBefore).toBeLessThan(words.length / 2);
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith("[voice] first-audio"));
    expect(line).toMatch(/at=\d{4}-\d\d-\d\dT[\d:.]+Z afterFirstDeltaMs=\d+ replyStillStreaming=true/);
    log.mockRestore();
  });

  it("reports per-reply voice health (engine, pieces, first audio, underruns, max gap)", async () => {
    const h = streamingHarness();
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["book the dentist"]));
    const health = h.session.state.voiceHealth!;
    expect(health).toMatchObject({ engine: "chatterbox", pieces: 3, underruns: 0, fallbacks: 0, failures: 0 });
    expect(health.maxGapMs).toBe(80);
    expect(health.firstAudioMs).not.toBeNull();
    expect(health.firstSynthMs).not.toBeNull();
    expect(h.session.state.underrunsTotal).toBe(0);
  });
});
