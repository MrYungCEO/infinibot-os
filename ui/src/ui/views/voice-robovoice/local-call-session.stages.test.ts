import { describe, expect, it } from "vitest";
import { LocalVoiceCallSession, micErrorText, type LocalCallDeps, type MicHandlers, type VoicePlayer } from "./local-call-session.js";
import { SILENT_LEVELS } from "./live-state.js";
import { ensureRunning, withTimeout } from "./mic-context.js";

function make(extra: Partial<LocalCallDeps> = {}) {
  let mic: MicHandlers | null = null;
  const player: VoicePlayer = {
    synth: async (t) => new Blob([t]),
    play: async () => undefined,
    stop: () => undefined,
    level: () => 0,
    playing: () => false,
    setOutput: async () => "applied",
    unlock: () => undefined,
  };
  const deps: LocalCallDeps = {
    onChange: () => undefined,
    openMic: async (_id, h) => {
      mic = h;
      return { pause: () => undefined, resume: () => undefined, destroy: async () => undefined, levels: () => SILENT_LEVELS, speaking: () => false };
    },
    transcribe: async (wav) => wav.text(),
    turn: async () => undefined,
    player,
    setTimer: () => 0,
    clearTimer: () => undefined,
    ...extra,
  };
  const session = new LocalVoiceCallSession(deps);
  return { session, mic: () => mic! };
}

describe("call steps (orb read-out)", () => {
  it("starting → listening → hearing → transcribing → thinking → listening", async () => {
    let releaseStt!: (t: string) => void;
    let releaseTurn!: () => void;
    const h = make({
      transcribe: () => new Promise<string>((r) => (releaseStt = r)),
      turn: (body, on) =>
        body.poll || body.ended
          ? Promise.resolve()
          : new Promise<void>((r) => {
              releaseTurn = () => {
                on({ delta: "Hi." });
                on({ done: true, text: "Hi." });
                r();
              };
            }),
    });
    expect(h.session.diagnostics().stage).toBe("idle");
    const begun = h.session.begin("main");
    expect(h.session.diagnostics().stage).toBe("starting");
    await begun;
    expect(h.session.diagnostics().stage).toBe("listening");
    h.mic().onSpeechStart();
    expect(h.session.diagnostics().stage).toBe("hearing");
    h.mic().onSpeechEnd(new Blob(["x"]));
    expect(h.session.diagnostics().stage).toBe("transcribing");
    expect(h.session.diagnostics().transcribing).toBe(1);
    releaseStt("hello there");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.session.diagnostics().stage).toBe("thinking");
    releaseTurn();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.session.diagnostics().stage).toBe("listening");
    expect(h.session.diagnostics().error).toBeNull();
  });

  it("a misfire goes back to listening", async () => {
    const h = make();
    await h.session.begin("main");
    h.mic().onSpeechStart();
    h.mic().onMisfire?.();
    expect(h.session.diagnostics().stage).toBe("listening");
  });

  it("a mic that never opens fails the call with a reason instead of hanging", async () => {
    const h = make({ openMic: () => new Promise(() => undefined), micOpenTimeoutMs: 30 });
    await h.session.begin("main");
    const d = h.session.diagnostics();
    expect(d.stage).toBe("error");
    expect(d.error).toMatch(/did not start within/);
  });

  it("a mic that opens after the timeout is closed again", async () => {
    let destroyed = false;
    let open!: (m: Awaited<ReturnType<LocalCallDeps["openMic"]>>) => void;
    const h = make({ openMic: () => new Promise((r) => (open = r)), micOpenTimeoutMs: 10 });
    await h.session.begin("main");
    open({ pause: () => undefined, resume: () => undefined, destroy: async () => void (destroyed = true), levels: () => SILENT_LEVELS, speaking: () => false });
    await new Promise((r) => setTimeout(r, 0));
    expect(destroyed).toBe(true);
  });

  it("speech-to-text that never answers times out with a visible reason, call keeps listening", async () => {
    const h = make({ transcribe: (_w, signal) => new Promise((_, j) => signal.addEventListener("abort", () => j(new DOMException("aborted", "AbortError")))), sttTimeoutMs: 20 });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["x"]));
    const d = h.session.diagnostics();
    expect(d.stage).toBe("listening");
    expect(d.error).toMatch(/no answer in/);
    expect(h.session.state.transcript.at(-1)?.text).toMatch(/speech-to-text failed/);
  });

  it("a reply that goes silent times out and the call listens again", async () => {
    const h = make({
      turn: (body, _on, signal) =>
        body.poll || body.ended ? Promise.resolve() : new Promise<void>((_, j) => signal.addEventListener("abort", () => j(new DOMException("aborted", "AbortError")))),
      turnIdleTimeoutMs: 20,
    });
    await h.session.begin("main");
    await h.session.onUtterance(new Blob(["what's up"]));
    expect(h.session.state.agentState).toBe("listening");
    expect(h.session.diagnostics().error).toMatch(/No reply from the agent/);
  });

  it("passes the mic's health through", async () => {
    const health = { ctxState: "suspended", frames: 0, lastFrameAt: 0, lastSoundAt: 0, peak: 0, deviceId: "d", label: "USB mic", trackLive: true, trackMuted: false, openedAt: 1 };
    const h = make({ openMic: async () => ({ pause: () => undefined, resume: () => undefined, destroy: async () => undefined, levels: () => SILENT_LEVELS, speaking: () => false, health: () => health }) });
    await h.session.begin("main");
    expect(h.session.diagnostics().mic).toEqual(health);
  });

  it("primes the mic inside the Voice tap", () => {
    let primed = 0;
    const h = make({ primeMic: () => primed++ });
    void h.session.startAudio();
    expect(primed).toBe(1);
  });
});

describe("mic helpers", () => {
  it("micErrorText names the cause", () => {
    expect(micErrorText(Object.assign(new Error("x"), { name: "NotAllowedError" }))).toMatch(/blocked/);
    expect(micErrorText(Object.assign(new Error("Requested device not found"), { name: "NotFoundError" }))).toMatch(/No microphone found/);
    expect(micErrorText(Object.assign(new Error("Could not start audio source"), { name: "NotReadableError" }))).toMatch(/busy/);
  });

  it("ensureRunning resumes a suspended context, and gives up on one that never starts", async () => {
    const ok = { state: "suspended" as AudioContextState, resume: async function (this: { state: string }) { this.state = "running"; } };
    expect(await ensureRunning(ok)).toBe(true);
    const stuck = { state: "suspended" as AudioContextState, resume: () => new Promise<void>(() => undefined) };
    expect(await ensureRunning(stuck, 10)).toBe(false);
  });

  it("withTimeout rejects with the message", async () => {
    await expect(withTimeout(new Promise(() => undefined), 5, "too slow")).rejects.toThrow("too slow");
    await expect(withTimeout(Promise.resolve(3), 50, "x")).resolves.toBe(3);
  });
});
